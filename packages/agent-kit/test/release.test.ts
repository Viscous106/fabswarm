// release_print over a fake escrow with the contract's states; the real PrintEscrow runs in adapter-evm's escrow.test.ts
// (anvil) and contracts/test/PrintEscrow.t.sol.
import { describe, expect, test } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { releasePrint, type EscrowLockState, type EscrowPort } from "../src/release.ts";
import type { KitCtx } from "../src/ctx.ts";

const KEY = `0x${"11".repeat(32)}` as const;
const me = privateKeyToAccount(KEY).address.toLowerCase();
const MILL = "0x00000000000000000000000000000000000000a1";
const LOCK_TX = `0x${"ab".repeat(32)}`;

function ctxWith(o: { client?: string; prints?: { type: "PrintStarted" | "PrintDone"; manufacturer: string; ref: string }[]; state?: EscrowLockState; isLock?: boolean; escrow?: boolean }) {
  const released: [number, string][] = [];
  const escrow: EscrowPort = {
    lockOf: async (ref) => (o.isLock !== false && ref === LOCK_TX ? { lockId: 3, payee: MILL } : null),
    getLock: async (id) => ({ lockId: id, payee: MILL, amount: 69_638_000n, state: o.state ?? "Delivered" }),
    release: async (id, from) => {
      released.push([id, from]);
      return `0x${"cd".repeat(32)}`;
    },
  };
  const prints = o.prints ?? [
    { type: "PrintStarted" as const, manufacturer: MILL, ref: LOCK_TX },
    { type: "PrintDone" as const, manufacturer: MILL, ref: `0x${"ef".repeat(32)}` },
  ];
  const ctx = {
    account: privateKeyToAccount(KEY),
    ports: { board: { getJob: async () => ({ client: o.client ?? me, prints, state: "Done" }) } },
    links: { tx: (h: string) => `https://hashscan.io/testnet/transaction/${h}` },
    ...(o.escrow === false ? {} : { escrow }),
  } as unknown as KitCtx;
  return { ctx, released };
}

describe("release_print: the client pays the manufacturer out of the lock after PrintDone", () => {
  test("a delivered lock is released by the client, with an explorer link", async () => {
    const { ctx, released } = ctxWith({});
    const r = await releasePrint(ctx, { jobId: 7 });
    expect(r).toMatchObject({ jobId: 7, lockId: 3, payee: MILL, amount: 69_638_000, tx: `0x${"cd".repeat(32)}` });
    expect(r.txLink).toMatch(/^https:\/\/hashscan\.io\//);
    expect(released).toEqual([[3, me]]);
  });
  test("refusals carry a code and never send anything", async () => {
    const cases: [Parameters<typeof ctxWith>[0], string][] = [
      [{ escrow: false }, "NO_ESCROW"],
      [{ client: MILL }, "NOT_CLIENT"],
      [{ prints: [{ type: "PrintStarted", manufacturer: MILL, ref: LOCK_TX }] }, "NOT_DONE"],
      [{ isLock: false }, "NO_LOCK"],
      [{ state: "Locked" }, "NOT_DELIVERED"],
      [{ state: "Disputed" }, "NOT_DELIVERED"],
      [{ state: "Released" }, "ALREADY_RELEASED"],
    ];
    for (const [o, code] of cases) {
      const { ctx, released } = ctxWith(o);
      await expect(releasePrint(ctx, { jobId: 7 })).rejects.toMatchObject({ code });
      expect(released).toEqual([]);
    }
  });
});
