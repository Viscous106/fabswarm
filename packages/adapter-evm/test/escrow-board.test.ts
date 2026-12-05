// escrowBoard (escrow.ts) with fakes: a manufacturer running with both x402 and PCBX_ESCROW_ADDRESS. An x402 print has no
// lock, so markDone must stand without one; a 0x chain payment that is not a lock is still refused (NO_LOCK).
import { describe, expect, test } from "vitest";
import type { JobBoardPort } from "@fabswarm/core";
import { escrowBoard } from "../src/escrow.ts";

const MILL = "0x00000000000000000000000000000000000000a1";

function fakes(ref: string) {
  const calls: string[] = [];
  const board = {
    markPrinting: async () => (calls.push("markPrinting"), "0xprint"),
    markDone: async () => (calls.push("markDone"), "0xdone"),
    getJob: async () => ({ prints: [{ type: "PrintStarted", manufacturer: MILL, ref }] }),
  } as unknown as JobBoardPort;
  const escrow = {
    lockOf: async (r: string) => (calls.push(`lockOf:${r}`), null),
    markDelivered: async () => (calls.push("markDelivered"), "0x"),
  } as never;
  return { calls, board: escrowBoard(board, escrow) };
}

describe("escrowBoard.markDone with a print paid without the escrow", () => {
  test("an x402 print (a Hedera transaction id) is done, never looked up as a lock", async () => {
    const f = fakes("0.0.9185802@1796501317.877334868");
    await expect(f.board.markDone({ jobId: 7, manufacturer: MILL, photoHash: `0x${"f0".repeat(32)}` } as never)).resolves.toBe("0xdone");
    expect(f.calls).toEqual(["markDone"]);
  });
  test("a 0x chain payment that is not a lock is still refused with NO_LOCK (after PrintDone is written)", async () => {
    const ref = `0x${"ab".repeat(32)}`;
    const f = fakes(ref);
    await expect(f.board.markDone({ jobId: 7, manufacturer: MILL, photoHash: `0x${"f0".repeat(32)}` } as never)).rejects.toMatchObject({ code: "NO_LOCK" });
    expect(f.calls).toEqual(["markDone", `lockOf:${ref}`]);
  });
});
