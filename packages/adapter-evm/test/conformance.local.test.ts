// The conformance suite against the phase-1 LocalJobBoard: proves the copied behaviour list is faithful before
// it is used to judge EvmJobBoard.
import { makeApi } from "@pcbx/api/testing";
import { boardConformance, VERIFIER, type BoardHarness } from "./boardConformance.ts";

boardConformance("LocalJobBoard", async (opts = {}) => {
  const api = makeApi({ t0: 1000, verifier: opts.verifier ?? VERIFIER });
  const h: BoardHarness = {
    kind: "local",
    board: api.board,
    t0: 1000,
    unit: 1n,
    setTime: async (t) => {
      api.clock.t = t;
    },
    fund: async (a, units) => {
      api.ledger.faucet(a, units);
    },
    balance: async (a) => BigInt(api.ledger.balance(a)),
    escrow: async (jobId) => BigInt(api.ledger.balance(`escrow:job:${jobId}`)),
    fees: async () => 0n,
  };
  return h;
});
