import { describe, expect, test } from "vitest";
import { commitment, type Address, type Hex } from "@fabswarm/core";
import { eventsSince } from "../src/events.ts";
import { BoardError } from "../src/jobBoard.ts";
import { makeApi, VERIFIER } from "./helpers.ts";

const CLIENT: Address = "0x00000000000000000000000000000000000000c1";
const D1: Address = "0x00000000000000000000000000000000000000d1";
const D2: Address = "0x00000000000000000000000000000000000000d2";
const MILL: Address = "0x00000000000000000000000000000000000000a1";
const H = (b: string) => `0x${b.repeat(32)}` as Hex;
const DL = { commitDl: 1100, revealDl: 1200, scoreDl: 1300 };
const BOUNTY = 300_000_000;

async function setup() {
  const api = makeApi({ t0: 1000 });
  api.ledger.faucet(CLIENT, 1_000_000_000);
  const { jobId } = await api.board.postJob({ client: CLIENT, draftHash: H("aa"), rulesHash: H("bb"), bounty: BOUNTY, ...DL });
  return { ...api, jobId };
}

// commit at t=1000, then reveal at t=1150
async function commitReveal(api: Awaited<ReturnType<typeof setup>>, designer: Address, layout: Hex, salt: Hex) {
  await api.board.commit({ jobId: api.jobId, designer, commitment: commitment(api.jobId, designer, layout, salt) });
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof BoardError) return e.code;
    throw e;
  }
  return "OK";
};

describe("posting a job", () => {
  test("deadlines must be in the future and in order", async () => {
    const { board } = makeApi({ t0: 1000 });
    const base = { client: CLIENT, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1 };
    expect(await code(board.postJob({ ...base, commitDl: 1200, revealDl: 1100, scoreDl: 1300 }))).toBe("BAD_DEADLINES");
    expect(await code(board.postJob({ ...base, commitDl: 1000, revealDl: 1100, scoreDl: 1300 }))).toBe("BAD_DEADLINES");
    expect(await code(board.postJob({ ...base, commitDl: 1100, revealDl: 1300, scoreDl: 1300 }))).toBe("BAD_DEADLINES");
  });

  test("the bounty moves from the client into the job's escrow", async () => {
    const { ledger, jobId } = await setup();
    expect(ledger.balance(CLIENT)).toBe(1_000_000_000 - BOUNTY);
    expect(ledger.balance(`escrow:job:${jobId}`)).toBe(BOUNTY);
  });

  test("a client who can't pay the bounty gets INSUFFICIENT_FUNDS and no job is created", async () => {
    const { board, ledger } = makeApi({ t0: 1000 });
    ledger.faucet(CLIENT, 10);
    await expect(board.postJob({ client: CLIENT, draftHash: H("aa"), rulesHash: H("bb"), bounty: 11, ...DL })).rejects.toMatchObject({ code: "INSUFFICIENT_FUNDS" });
    expect(await code(board.getJob(1))).toBe("NO_JOB");
  });

  test("an unknown job is NO_JOB", async () => {
    const { board } = makeApi();
    expect(await code(board.getJob(42))).toBe("NO_JOB");
  });
});

describe("commit and reveal", () => {
  test("commit closes at commitDl and is once per designer", async () => {
    const api = await setup();
    await commitReveal(api, D1, H("11"), H("01"));
    expect(await code(api.board.commit({ jobId: api.jobId, designer: D1, commitment: H("ff") }))).toBe("ALREADY_COMMITTED");
    api.clock.t = 1100;
    expect(await code(api.board.commit({ jobId: api.jobId, designer: D2, commitment: H("ff") }))).toBe("COMMIT_CLOSED");
  });

  test("reveal is only allowed in [commitDl, revealDl)", async () => {
    const api = await setup();
    await commitReveal(api, D1, H("11"), H("01"));
    expect(await code(api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") }))).toBe("REVEAL_WINDOW");
    api.clock.t = 1200;
    expect(await code(api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") }))).toBe("REVEAL_WINDOW");
  });

  test("a reveal must match the commitment, and happens once", async () => {
    const api = await setup();
    await commitReveal(api, D1, H("11"), H("01"));
    api.clock.t = 1150;
    expect(await code(api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("02") }))).toBe("COMMIT_MISMATCH");
    expect(await code(api.board.reveal({ jobId: api.jobId, designer: D2, layoutHash: H("11"), salt: H("01") }))).toBe("COMMIT_MISMATCH");
    expect(await code(api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") }))).toBe("OK");
    expect(await code(api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") }))).toBe("ALREADY_REVEALED");
  });
});

describe("scoring and the winner", () => {
  async function twoRevealed() {
    const api = await setup();
    await commitReveal(api, D1, H("11"), H("01"));
    await commitReveal(api, D2, H("22"), H("02"));
    api.clock.t = 1150;
    await api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") }); // order 1
    await api.board.reveal({ jobId: api.jobId, designer: D2, layoutHash: H("22"), salt: H("02") }); // order 2
    return api;
  }
  const score = (api: Awaited<ReturnType<typeof setup>>, designer: Address, pass: boolean, areaMm2: number, verifier: Address = VERIFIER) =>
    api.board.postScore({ jobId: api.jobId, designer, pass, areaMm2, reportHash: H("33"), verifier });

  test("only the configured verifier can score, only revealed designers, only once, only before scoreDl", async () => {
    const api = await twoRevealed();
    expect(await code(score(api, D1, true, 800, D2))).toBe("NOT_VERIFIER");
    expect(await code(score(api, "0x00000000000000000000000000000000000000d9", true, 800))).toBe("NOT_REVEALED");
    expect(await code(score(api, D1, true, 800))).toBe("OK"); // still in the Reveal window: allowed
    expect(await code(score(api, D1, true, 700))).toBe("ALREADY_SCORED");
    api.clock.t = 1300;
    expect(await code(score(api, D2, true, 600))).toBe("SCORE_CLOSED");
  });

  test("a board configured with the zero address as verifier accepts no scores at all", async () => {
    const zero = "0x0000000000000000000000000000000000000000" as Address;
    const api = makeApi({ t0: 1000, verifier: zero });
    api.ledger.faucet(CLIENT, 1_000_000_000);
    const { jobId } = await api.board.postJob({ client: CLIENT, draftHash: H("aa"), rulesHash: H("bb"), bounty: BOUNTY, ...DL });
    await api.board.commit({ jobId, designer: D1, commitment: commitment(jobId, D1, H("11"), H("01")) });
    api.clock.t = 1150;
    await api.board.reveal({ jobId, designer: D1, layoutHash: H("11"), salt: H("01") });
    expect(await code(api.board.postScore({ jobId, designer: D1, pass: true, areaMm2: 812, reportHash: H("33"), verifier: zero }))).toBe("NOT_VERIFIER");
  });

  test("the verifier check ignores address letter case", async () => {
    const api = await twoRevealed();
    expect(await code(score(api, D1, true, 800, "0x00000000000000000000000000000000000000FE" as Address))).toBe("OK");
  });

  test("the smallest passing area wins; failing layouts never win", async () => {
    const api = await twoRevealed();
    await score(api, D1, false, 100);
    await score(api, D2, true, 900);
    api.clock.t = 1300;
    expect((await api.board.finalize({ jobId: api.jobId, caller: CLIENT })).winner).toBe(D2);
  });

  test("equal areas: the earlier reveal wins", async () => {
    const api = await twoRevealed();
    await score(api, D2, true, 812);
    await score(api, D1, true, 812);
    api.clock.t = 1300;
    expect((await api.board.finalize({ jobId: api.jobId, caller: CLIENT })).winner).toBe(D1);
  });

  test("finalize pays the bounty to the winner, once", async () => {
    const api = await twoRevealed();
    await score(api, D1, true, 812);
    expect(await code(api.board.finalize({ jobId: api.jobId, caller: CLIENT }))).toBe("TOO_EARLY");
    api.clock.t = 1300;
    await api.board.finalize({ jobId: api.jobId, caller: CLIENT });
    expect(api.ledger.balance(D1)).toBe(BOUNTY);
    expect(api.ledger.balance(`escrow:job:${api.jobId}`)).toBe(0);
    expect(await code(api.board.finalize({ jobId: api.jobId, caller: CLIENT }))).toBe("SETTLED");
    expect(await code(api.board.refund({ jobId: api.jobId, caller: CLIENT }))).toBe("SETTLED");
  });

  test("with no passing layout, finalize is NO_PASS and refund returns the bounty", async () => {
    const api = await twoRevealed();
    await score(api, D1, false, 812);
    api.clock.t = 1300;
    expect(await code(api.board.finalize({ jobId: api.jobId, caller: CLIENT }))).toBe("NO_PASS");
    await api.board.refund({ jobId: api.jobId, caller: CLIENT });
    expect(api.ledger.balance(CLIENT)).toBe(1_000_000_000);
    expect((await api.board.getJob(api.jobId)).state).toBe("Refunded");
  });

  test("refund is refused when a layout passed", async () => {
    const api = await twoRevealed();
    await score(api, D1, true, 812);
    api.clock.t = 1300;
    expect(await code(api.board.refund({ jobId: api.jobId, caller: CLIENT }))).toBe("HAS_PASS");
  });
});

describe("states, printing and events", () => {
  test("the state follows the clock, then finalize, then the print events", async () => {
    const api = await setup();
    const state = async () => (await api.board.getJob(api.jobId)).state;
    expect(await state()).toBe("Commit");
    await commitReveal(api, D1, H("11"), H("01"));
    api.clock.t = 1100;
    expect(await state()).toBe("Reveal");
    await api.board.reveal({ jobId: api.jobId, designer: D1, layoutHash: H("11"), salt: H("01") });
    api.clock.t = 1200;
    expect(await state()).toBe("Scoring");
    await api.board.postScore({ jobId: api.jobId, designer: D1, pass: true, areaMm2: 812, reportHash: H("33"), verifier: VERIFIER });
    expect(await code(api.board.markPrinting({ jobId: api.jobId, manufacturer: MILL, paymentRef: "L-9" }))).toBe("NOT_FINALIZED");
    api.clock.t = 1300;
    await api.board.finalize({ jobId: api.jobId, caller: CLIENT });
    expect(await state()).toBe("Finalized");
    await api.board.markPrinting({ jobId: api.jobId, manufacturer: MILL, paymentRef: "L-9" });
    expect(await state()).toBe("Printing");
    await api.board.markDone({ jobId: api.jobId, manufacturer: MILL, photoHash: H("44") });
    expect(await state()).toBe("Done");

    const job = await api.board.getJob(api.jobId);
    expect(job).toMatchObject({ client: CLIENT, bounty: BOUNTY, winner: D1, commits: [D1] });
    expect(job.reveals).toEqual([{ designer: D1, layoutHash: H("11"), order: 1 }]);
    expect(job.prints).toEqual([
      { type: "PrintStarted", manufacturer: MILL, ref: "L-9" },
      { type: "PrintDone", manufacturer: MILL, ref: H("44") },
    ]);

    const types = eventsSince(api.db, 0).map((e) => e.type).filter((t) => t !== "Payment");
    expect(types).toEqual(["JobPosted", "Committed", "Revealed", "Scored", "Finalized", "PrintStarted", "PrintDone"]);
    expect(eventsSince(api.db, 0).every((e) => e.type === "Payment" || e.jobId === api.jobId)).toBe(true);
  });

  test("events(sinceSeq) returns only newer events", async () => {
    const api = await setup();
    const all = await api.board.events(0);
    const last = all.at(-1)!.seq;
    await commitReveal(api, D1, H("11"), H("01"));
    expect((await api.board.events(last)).map((e) => e.type)).toEqual(["Committed"]);
  });
});
