import { describe, expect, it } from "vitest";
import { releaseAfterPrint } from "../src/autopilot.ts";

const CLIENT = "0x00000000000000000000000000000000000000c1";
const REF = `0x${"ab".repeat(32)}`;
type State = "Locked" | "Delivered" | "Disputed" | "Released" | "Refunded";

function fakeEscrow(o: { isLock: boolean; state: State }) {
  const released: [number, string][] = [];
  const lock = { lockId: 4, jobId: 7, client: CLIENT, payee: "0x00000000000000000000000000000000000000a1", amount: 1n, quoteHash: "0x00", deliverBy: 0, reviewSeconds: 600 };
  return {
    released,
    escrow: {
      lockOf: async (ref: string) => (o.isLock && ref === REF ? { ...lock, state: "Locked" as const } : null),
      getLock: async () => ({ ...lock, state: o.state }),
      release: async (id: number, from: string) => {
        released.push([id, from]);
        return `0x${"cd".repeat(32)}`;
      },
    } as never,
  };
}

describe("releaseAfterPrint: the money moves to the manufacturer only after delivery", () => {
  it("a delivered lock is released by the client", async () => {
    const f = fakeEscrow({ isLock: true, state: "Delivered" });
    const r = await releaseAfterPrint(f.escrow, { paymentRef: REF, client: CLIENT, done: true });
    expect(r).toMatchObject({ lockId: 4, state: "Released", released: `0x${"cd".repeat(32)}` });
    expect(f.released).toEqual([[4, CLIENT]]);
  });
  it("reads the lock's state now, not from the lock event: an undelivered print is not released", async () => {
    const f = fakeEscrow({ isLock: true, state: "Locked" });
    const r = await releaseAfterPrint(f.escrow, { paymentRef: REF, client: CLIENT, done: false });
    expect(r.released).toBeNull();
    expect(r.why).toMatch(/refundable to the client after its deadline/);
    expect(f.released).toEqual([]);
  });
  it("a disputed lock is left to the verifier, and a plain payment has nothing to release", async () => {
    const d = fakeEscrow({ isLock: true, state: "Disputed" });
    expect((await releaseAfterPrint(d.escrow, { paymentRef: REF, client: CLIENT, done: true })).why).toMatch(/Disputed, not Delivered/);
    const p = fakeEscrow({ isLock: false, state: "Delivered" });
    const r = await releaseAfterPrint(p.escrow, { paymentRef: "ledger-tx-1", client: CLIENT, done: true });
    expect(r).toMatchObject({ released: null, lockId: null });
    expect(p.released).toEqual([]);
  });
});
