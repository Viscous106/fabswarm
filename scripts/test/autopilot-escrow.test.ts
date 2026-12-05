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
    const lines: string[] = [];
    expect(await releaseAfterPrint(f.escrow, REF, CLIENT, (l) => lines.push(l))).toBe(`0x${"cd".repeat(32)}`);
    expect(f.released).toEqual([[4, CLIENT]]);
    expect(lines.join("\n")).toMatch(/released lock 4/);
  });
  it("reads the lock's state now, not from the lock event: an undelivered or disputed lock is not released", async () => {
    for (const state of ["Locked", "Disputed"] as const) {
      const f = fakeEscrow({ isLock: true, state });
      const lines: string[] = [];
      expect(await releaseAfterPrint(f.escrow, REF, CLIENT, (l) => lines.push(l))).toBeNull();
      expect(lines.join("\n")).toMatch(new RegExp(`${state}, not Delivered`));
      expect(f.released).toEqual([]);
    }
  });
  it("waits for the manufacturer's markDelivered (its own transaction after PrintDone), then releases; gives up after `tries`", async () => {
    const states: State[] = ["Locked", "Locked", "Delivered"];
    const f = fakeEscrow({ isLock: true, state: "Locked" });
    const sleeps: number[] = [];
    (f.escrow as { getLock: () => Promise<unknown> }).getLock = async () => ({ lockId: 4, amount: 1n, payee: "0xa1", state: states.shift() ?? "Delivered" });
    const lines: string[] = [];
    const tx = await releaseAfterPrint(f.escrow, REF, CLIENT, (l) => lines.push(l), undefined, { tries: 5, delayMs: 2000, sleep: async (ms) => void sleeps.push(ms) });
    expect(tx).toBe(`0x${"cd".repeat(32)}`);
    expect(sleeps).toEqual([2000, 2000]);
    expect(lines[0]).toMatch(/waiting for the manufacturer's markDelivered/);
    const never = fakeEscrow({ isLock: true, state: "Locked" });
    const n: number[] = [];
    expect(await releaseAfterPrint(never.escrow, REF, CLIENT, () => {}, undefined, { tries: 3, sleep: async (ms) => void n.push(ms) })).toBeNull();
    expect(n).toHaveLength(2);
    expect(never.released).toEqual([]);
  });
  it("a plain payment has nothing to release", async () => {
    const p = fakeEscrow({ isLock: false, state: "Delivered" });
    expect(await releaseAfterPrint(p.escrow, "ledger-tx-1", CLIENT, () => {})).toBeNull();
    expect(p.released).toEqual([]);
  });
});
