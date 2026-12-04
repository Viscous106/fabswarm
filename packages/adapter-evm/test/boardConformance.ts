// The phase-1 job-board behaviour (services/api/test/jobBoard.test.ts, the plan's W5 list) as a suite any
// JobBoardPort must pass: same addresses, same relative deadlines, same amounts, same error codes.
// It runs against LocalJobBoard (to prove the copy is faithful) and against EvmJobBoard on anvil.
//
// Differences that are inherent to a chain are asserted explicitly per backend, never skipped:
//   - txRef: "E-<seq>" locally, a 0x tx hash on chain;
//   - gas: the chain charges the sender a fee; balances are checked as start - bounty - fees, with fees == 0
//     locally and > 0 on chain;
//   - Payment events: the local ledger logs one per transfer; on chain the bounty moves as native value, so the
//     board's event stream has none (balances prove the movement instead);
//   - seq: contiguous 1, 2, 3... locally; block * 10^7 + log index on chain (increasing, not contiguous);
//   - event data: on chain each event also carries data.txRef (for explorer links).
import { commitment, type Address, type BoardEvent, type Hex, type JobBoardPort } from "@fabswarm/core";
import { describe, expect, test } from "vitest";

export const CLIENT: Address = "0x00000000000000000000000000000000000000c1";
export const D1: Address = "0x00000000000000000000000000000000000000d1";
export const D2: Address = "0x00000000000000000000000000000000000000d2";
export const D9: Address = "0x00000000000000000000000000000000000000d9";
export const MILL: Address = "0x00000000000000000000000000000000000000a1";
export const VERIFIER: Address = "0x00000000000000000000000000000000000000fe";
export const ZERO: Address = "0x0000000000000000000000000000000000000000";
export const ACTORS = [CLIENT, D1, D2, D9, MILL, VERIFIER] as const;

export interface BoardHarness {
  kind: "local" | "chain";
  board: JobBoardPort;
  t0: number; // "now" when the harness was made; deadlines are t0 + 100/200/300 like the phase-1 test's 1000 + ...
  setTime(t: number): Promise<void>; // move the clock forward (the chain: mine a block at t)
  fund(address: Address, units: number): Promise<void>; // set a balance in port units (tinybars)
  balance(address: Address): Promise<bigint>; // in the backend's base units
  escrow(jobId: number): Promise<bigint>; // base units held for this job
  fees(address: Address): Promise<bigint>; // base units the backend charged this address for its own actions
  unit: bigint; // base units per port unit
}

export type MakeHarness = (opts?: { verifier?: Address }) => Promise<BoardHarness>;

const H = (b: string) => `0x${b.repeat(32)}` as Hex;
const BOUNTY = 300_000_000;
const START = 1_000_000_000;

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    const c = (e as { code?: unknown }).code;
    if (typeof c === "string") return c;
    throw e;
  }
  return "OK";
};

export function boardConformance(name: string, make: MakeHarness): void {
  const dl = (h: BoardHarness) => ({ commitDl: h.t0 + 100, revealDl: h.t0 + 200, scoreDl: h.t0 + 300 });

  async function setup() {
    const h = await make();
    await h.fund(CLIENT, START);
    const { jobId, txRef } = await h.board.postJob({ client: CLIENT, draftHash: H("aa"), rulesHash: H("bb"), bounty: BOUNTY, ...dl(h) });
    return { ...h, jobId, txRef };
  }
  type Api = Awaited<ReturnType<typeof setup>>;

  const commitOnly = (api: Api, designer: Address, layout: Hex, salt: Hex) =>
    api.board.commit({ jobId: api.jobId, designer, commitment: commitment(api.jobId, designer, layout, salt) });

  describe(`${name}: posting a job`, () => {
    test("deadlines must be in the future and in order", async () => {
      const h = await make();
      await h.fund(CLIENT, START);
      const t = h.t0;
      const base = { client: CLIENT, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1 };
      expect(await code(h.board.postJob({ ...base, commitDl: t + 200, revealDl: t + 100, scoreDl: t + 300 }))).toBe("BAD_DEADLINES");
      expect(await code(h.board.postJob({ ...base, commitDl: t, revealDl: t + 100, scoreDl: t + 300 }))).toBe("BAD_DEADLINES");
      expect(await code(h.board.postJob({ ...base, commitDl: t + 100, revealDl: t + 300, scoreDl: t + 300 }))).toBe("BAD_DEADLINES");
    });

    test("the bounty moves from the client into the job's escrow", async () => {
      const api = await setup();
      const fees = await api.fees(CLIENT);
      if (api.kind === "chain") expect(fees > 0n).toBe(true); // inherent: the client paid gas for postJob
      else expect(fees).toBe(0n);
      expect(await api.balance(CLIENT)).toBe(BigInt(START - BOUNTY) * api.unit - fees);
      expect(await api.escrow(api.jobId)).toBe(BigInt(BOUNTY) * api.unit);
    });

    test("a client who can't pay the bounty gets INSUFFICIENT_FUNDS and no job is created", async () => {
      const h = await make();
      await h.fund(CLIENT, 10);
      expect(await code(h.board.postJob({ client: CLIENT, draftHash: H("aa"), rulesHash: H("bb"), bounty: 11, ...dl(h) }))).toBe("INSUFFICIENT_FUNDS");
      expect(await code(h.board.getJob(1))).toBe("NO_JOB");
    });

    test("an unknown job is NO_JOB", async () => {
      const h = await make();
      expect(await code(h.board.getJob(42))).toBe("NO_JOB");
    });

    test("txRef: E-<seq> locally, the transaction hash on chain", async () => {
      const api = await setup();
      if (api.kind === "chain") expect(api.txRef).toMatch(/^0x[0-9a-f]{64}$/);
      else expect(api.txRef).toMatch(/^E-[1-9][0-9]*$/);
    });
  });

  describe(`${name}: commit and reveal`, () => {
    test("commit closes at commitDl and is once per designer", async () => {
      const api = await setup();
      await commitOnly(api, D1, H("11"), H("01"));
      expect(await code(api.board.commit({ jobId: api.jobId, designer: D1, commitment: H("ff") }))).toBe("ALREADY_COMMITTED");
      await api.setTime(api.t0 + 100);
      expect(await code(api.board.commit({ jobId: api.jobId, designer: D2, commitment: H("ff") }))).toBe("COMMIT_CLOSED");
    });

    test("reveal is only allowed in [commitDl, revealDl)", async () => {
      const api = await setup();
      await commitOnly(api, D1, H("11"), H("01"));
      expect(await code(api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") }))).toBe("REVEAL_WINDOW");
      await api.setTime(api.t0 + 200);
      expect(await code(api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") }))).toBe("REVEAL_WINDOW");
    });

    test("a reveal must match the commitment, and happens once", async () => {
      const api = await setup();
      await commitOnly(api, D1, H("11"), H("01"));
      await api.setTime(api.t0 + 150);
      expect(await code(api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("02") }))).toBe("COMMIT_MISMATCH");
      expect(await code(api.board.reveal({ jobId: api.jobId, designer: D2, layoutHash: H("11"), salt: H("01") }))).toBe("COMMIT_MISMATCH");
      expect(await code(api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") }))).toBe("OK");
      expect(await code(api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") }))).toBe("ALREADY_REVEALED");
    });
  });

  describe(`${name}: scoring and the winner`, () => {
    async function twoRevealed() {
      const api = await setup();
      await commitOnly(api, D1, H("11"), H("01"));
      await commitOnly(api, D2, H("22"), H("02"));
      await api.setTime(api.t0 + 150);
      await api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") }); // order 1
      await api.board.reveal({ jobId: api.jobId, designer: D2, layoutHash: H("22"), salt: H("02") }); // order 2
      return api;
    }
    const score = (api: Api, designer: Address, pass: boolean, areaMm2: number, verifier: Address = VERIFIER) =>
      api.board.postScore({ jobId: api.jobId, designer, pass, areaMm2, reportHash: H("33"), verifier });

    test("only the configured verifier can score, only revealed designers, only once, only before scoreDl", async () => {
      const api = await twoRevealed();
      expect(await code(score(api, D1, true, 800, D2))).toBe("NOT_VERIFIER");
      expect(await code(score(api, D9, true, 800))).toBe("NOT_REVEALED");
      expect(await code(score(api, D1, true, 800))).toBe("OK"); // still in the Reveal window: allowed
      expect(await code(score(api, D1, true, 700))).toBe("ALREADY_SCORED");
      await api.setTime(api.t0 + 300);
      expect(await code(score(api, D2, true, 600))).toBe("SCORE_CLOSED");
    });

    test("a board configured with the zero address as verifier accepts no scores at all", async () => {
      const h = await make({ verifier: ZERO });
      await h.fund(CLIENT, START);
      const { jobId } = await h.board.postJob({ client: CLIENT, draftHash: H("aa"), rulesHash: H("bb"), bounty: BOUNTY, ...dl(h) });
      await h.board.commit({ jobId, designer: D1, commitment: commitment(jobId, D1, H("11"), H("01")) });
      await h.setTime(h.t0 + 150);
      await h.board.reveal({ jobId, designer: D1, layoutHash: H("11"), salt: H("01") });
      expect(await code(h.board.postScore({ jobId, designer: D1, pass: true, areaMm2: 812, reportHash: H("33"), verifier: ZERO }))).toBe("NOT_VERIFIER");
    });

    test("the verifier check ignores address letter case", async () => {
      const api = await twoRevealed();
      expect(await code(score(api, D1, true, 800, "0x00000000000000000000000000000000000000FE" as Address))).toBe("OK");
    });

    test("the smallest passing area wins; failing layouts never win", async () => {
      const api = await twoRevealed();
      await score(api, D1, false, 100);
      await score(api, D2, true, 900);
      await api.setTime(api.t0 + 300);
      expect((await api.board.finalize({ jobId: api.jobId, caller: CLIENT })).winner).toBe(D2);
    });

    test("equal areas: the earlier reveal wins", async () => {
      const api = await twoRevealed();
      await score(api, D2, true, 812);
      await score(api, D1, true, 812);
      await api.setTime(api.t0 + 300);
      expect((await api.board.finalize({ jobId: api.jobId, caller: CLIENT })).winner).toBe(D1);
    });

    test("finalize pays the bounty to the winner, once", async () => {
      const api = await twoRevealed();
      await score(api, D1, true, 812);
      expect(await code(api.board.finalize({ jobId: api.jobId, caller: CLIENT }))).toBe("TOO_EARLY");
      await api.setTime(api.t0 + 300);
      const before = await api.balance(D1);
      await api.board.finalize({ jobId: api.jobId, caller: CLIENT }); // the client pays any fee, not the winner
      expect((await api.balance(D1)) - before).toBe(BigInt(BOUNTY) * api.unit);
      expect(await api.escrow(api.jobId)).toBe(0n);
      expect(await code(api.board.finalize({ jobId: api.jobId, caller: CLIENT }))).toBe("SETTLED");
      expect(await code(api.board.refund({ jobId: api.jobId, caller: CLIENT }))).toBe("SETTLED");
    });

    test("with no passing layout, finalize is NO_PASS and refund returns the bounty", async () => {
      const api = await twoRevealed();
      await score(api, D1, false, 812);
      await api.setTime(api.t0 + 300);
      expect(await code(api.board.finalize({ jobId: api.jobId, caller: CLIENT }))).toBe("NO_PASS");
      await api.board.refund({ jobId: api.jobId, caller: CLIENT });
      expect(await api.balance(CLIENT)).toBe(BigInt(START) * api.unit - (await api.fees(CLIENT)));
      expect((await api.board.getJob(api.jobId)).state).toBe("Refunded");
    });

    test("refund is refused when a layout passed", async () => {
      const api = await twoRevealed();
      await score(api, D1, true, 812);
      await api.setTime(api.t0 + 300);
      expect(await code(api.board.refund({ jobId: api.jobId, caller: CLIENT }))).toBe("HAS_PASS");
    });
  });

  describe(`${name}: states, printing and events`, () => {
    test("the state follows the clock, then finalize, then the print events", async () => {
      const api = await setup();
      const state = async () => (await api.board.getJob(api.jobId)).state;
      expect(await state()).toBe("Commit");
      await commitOnly(api, D1, H("11"), H("01"));
      await api.setTime(api.t0 + 100);
      expect(await state()).toBe("Reveal");
      await api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") });
      await api.setTime(api.t0 + 200);
      expect(await state()).toBe("Scoring");
      await api.board.postScore({ jobId: api.jobId, designer: D1, pass: true, areaMm2: 812, reportHash: H("33"), verifier: VERIFIER });
      expect(await code(api.board.markPrinting({ jobId: api.jobId, manufacturer: MILL, paymentRef: "L-9" }))).toBe("NOT_FINALIZED");
      await api.setTime(api.t0 + 300);
      await api.board.finalize({ jobId: api.jobId, caller: CLIENT });
      expect(await state()).toBe("Finalized");
      await api.board.markPrinting({ jobId: api.jobId, manufacturer: MILL, paymentRef: "L-9" });
      expect(await state()).toBe("Printing");
      await api.board.markDone({ jobId: api.jobId, manufacturer: MILL, photoHash: H("44") });
      expect(await state()).toBe("Done");

      const job = await api.board.getJob(api.jobId);
      expect(job).toMatchObject({ client: CLIENT, bounty: BOUNTY, winner: D1, commits: [D1] });
      expect(job.reveals).toEqual([{ designer: D1, layoutHash: H("11"), order: 1 }]);
      expect(job.scores).toEqual([{ designer: D1, pass: true, areaMm2: 812, reportHash: H("33") }]);
      expect(job.prints).toEqual([
        { type: "PrintStarted", manufacturer: MILL, ref: "L-9" },
        { type: "PrintDone", manufacturer: MILL, ref: H("44") },
      ]);
      expect(await api.board.listJobs()).toEqual([job]);

      const all = await api.board.events(0);
      const board = all.filter((e) => e.type !== "Payment");
      expect(board.map((e) => e.type)).toEqual(["JobPosted", "Committed", "Revealed", "Scored", "Finalized", "PrintStarted", "PrintDone"]);
      expect(board.every((e) => e.jobId === api.jobId)).toBe(true);
      const payments = all.filter((e) => e.type === "Payment");
      if (api.kind === "chain") expect(payments).toEqual([]); // inherent: value moves natively, not as a board event
      else expect(payments.length).toBeGreaterThan(0);

      // The same event data on both backends (the chain adds a txRef for explorer links).
      const data = (e: BoardEvent) => {
        const { txRef, ...rest } = e.data;
        if (api.kind === "chain") expect(txRef).toMatch(/^0x[0-9a-f]{64}$/);
        else expect(txRef).toBeUndefined();
        return rest;
      };
      expect(board.map(data)).toEqual([
        { client: CLIENT, bounty: BOUNTY, draftHash: H("aa"), rulesHash: H("bb"), ...dl(api) },
        { designer: D1, commitment: commitment(api.jobId, D1, H("11"), H("01")) },
        { designer: D1, layoutHash: H("11"), order: 1 },
        { designer: D1, pass: true, areaMm2: 812, reportHash: H("33") },
        { winner: D1, bounty: BOUNTY, caller: CLIENT },
        { manufacturer: MILL, paymentRef: "L-9" },
        { manufacturer: MILL, photoHash: H("44") },
      ]);

      const seqs = all.map((e) => e.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      expect(new Set(seqs).size).toBe(seqs.length);
      if (api.kind === "local") expect(seqs).toEqual(seqs.map((_, i) => i + 1));
      expect(all.every((e) => Number.isSafeInteger(e.ts) && e.ts > 0)).toBe(true);
    });

    test("events(sinceSeq) returns only newer events", async () => {
      const api = await setup();
      const all = await api.board.events(0);
      const last = all.at(-1)!.seq;
      await commitOnly(api, D1, H("11"), H("01"));
      expect((await api.board.events(last)).map((e) => e.type)).toEqual(["Committed"]);
    });
  });
}
