import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { verifyMessage } from "viem";
import {
  canonicalBytes, canonicalize, decodeHeader, encodeHeader, DEFAULT_ORDER, hashJson, HEADERS, mergeRules, MILL_CARD, MILL_RULES, price, QuoteLogEntry, quoteLogDigest, Rules,
  type Hex, type PaymentRequired, type RateCard,
} from "@fabswarm/core";
import { jobFingerprint } from "../src/budget.ts";
import { budgetStatus, doctor, getQuotes, jobStatus, payAndPrint, postJob, printStatus } from "../src/client.ts";
import { ATTACKER, cleanup, D1, DRAFT, DURATIONS, KEY_CLIENT, LIBRARY, MILL, MILL_PRICE, RATECARD, RULES, pick, setup, SIM_HONEST, SIM_QUOTED } from "./harness.ts";

afterAll(cleanup);
const MILL_NAME = "mill.fabswarm.eth";
const SIM_NAME = "sim.fabswarm.eth";
const isPrint = (url: string, who: 8791 | 8792 = 8791) => url.endsWith(`:${who}/print`);

describe("postJob", () => {
  test("merges both manufacturers' rules with the draft limits, uploads draft and rules, and rulesHash == hashJson(merged)", async () => {
    const s = await setup();
    const r = await postJob(s.client, DRAFT, 300_000_000, DURATIONS);
    const mfrRules = await Promise.all([MILL_NAME, SIM_NAME].map(async (n) => Rules.parse(JSON.parse((await s.registry.getText(n, RULES))!))));
    const merged = mergeRules(mfrRules, DRAFT.limits);
    expect(merged.maxWidth).toBe(8000); // the draft's own limit is tighter than the mills'
    expect(r.rules).toEqual(merged);

    const job = await s.board.getJob(r.jobId);
    expect(job.rulesHash).toBe(hashJson(merged));
    expect(job.draftHash).toBe(hashJson(DRAFT));
    expect([r.rulesHash, r.draftHash]).toEqual([job.rulesHash, job.draftHash]);
    expect(Array.from(await s.files.get(job.rulesHash))).toEqual(Array.from(canonicalBytes(merged)));
    expect(Array.from(await s.files.get(job.draftHash))).toEqual(Array.from(canonicalBytes(DRAFT)));
    expect(job.client).toBe(s.client.account.address.toLowerCase());
    expect(job.bounty).toBe(300_000_000);
    expect([job.commitDl, job.revealDl, job.scoreDl]).toEqual([1060, 1120, 1180]); // now + the minutes, one window after the other
    expect(job.state).toBe("Commit");
    expect(r.txRef).toMatch(/^E-/);
    expect(s.api.ledger.balance(s.client.account.address)).toBe(1_000_000_000 - 300_000_000);
  });

  test("the bounty is recorded against the budget under the new job id", async () => {
    const s = await setup();
    const r = await postJob(s.client, DRAFT, 300_000_000, DURATIONS);
    expect(s.paid(s.client, `bounty:${r.jobId}`)).toMatchObject({ amount: 300_000_000 });
    expect(Object.values(s.stateOf(s.client).spentByDay)).toEqual([300_000_000]);
  });

  test("a bounty over maxBounty makes the agent ask the human, and no job exists", async () => {
    const s = await setup();
    await expect(postJob(s.client, DRAFT, 500_000_001, DURATIONS)).rejects.toThrow(/ask the human/);
    expect(await s.board.listJobs()).toEqual([]);
    expect(s.api.ledger.balance(s.client.account.address)).toBe(1_000_000_000);
  });

  test("a bad draft, a draft from another footprint library, and silly durations are refused before anything is uploaded", async () => {
    const s = await setup();
    await expect(postJob(s.client, { ...DRAFT, parts: [] }, 1_000_000, DURATIONS)).rejects.toThrow(/draft/i);
    await expect(postJob(s.client, { ...DRAFT, library: `0x${"00".repeat(32)}` }, 1_000_000, DURATIONS)).rejects.toThrow(new RegExp(LIBRARY));
    await expect(postJob(s.client, DRAFT, 1_000_000, { commitMin: 0, revealMin: 1, scoreMin: 1 })).rejects.toThrow(/commitMin/);
    await expect(postJob(s.client, DRAFT, 0, DURATIONS)).rejects.toThrow(/bounty/i);
    expect(await s.board.listJobs()).toEqual([]);
  });
});

describe("getQuotes", () => {
  test("on a finalized job: mill verdict ok, sim verdict AMOUNT, and the sim is the CHEAPER offer", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const q = await getQuotes(s.client, jobId);
    expect(q.map((e) => e.manufacturer)).toEqual([MILL_NAME, SIM_NAME]);
    const [mill, sim] = q;
    expect(mill!.verdict).toEqual({ ok: true, expected: MILL_PRICE, reasons: [], issues: [] });
    expect(sim!.verdict).toEqual({ ok: false, expected: SIM_HONEST, reasons: ["AMOUNT"], issues: [] });
    expect(mill!.req!.amount).toBe(String(MILL_PRICE));
    expect(sim!.req!.amount).toBe(String(SIM_QUOTED));
    expect(Number(sim!.req!.amount)).toBeLessThan(Number(mill!.req!.amount));
  });

  test("the draft's order reaches both manufacturers: the mill refuses ENIG, the JLC-style fab prices it (and still cheats)", async () => {
    const s = await setup();
    const order = { ...DEFAULT_ORDER, qty: 10, finish: "enig" as const, mask: "black" as const };
    const { jobId } = await s.finalizedJob(s.client, { ...DRAFT, order });
    const [mill, sim] = await getQuotes(s.client, jobId);
    expect(mill!.verdict).toBeNull();
    expect(mill!.error).toMatch(/refused to quote: CANNOT_MAKE \(HTTP 409\)/);
    // $5 offer for 10 boards + $17.70 ENIG; black mask is free. The sim asks x1.4 of that and is caught.
    expect(sim!.verdict).toEqual({ ok: false, expected: 227_000_000, reasons: ["AMOUNT"], issues: [{ code: "OPTION_FEE", severity: "extra", message: "ENIG finish costs extra" }] });
    expect(sim!.req!.amount).toBe(String(Math.round(227_000_000 * 1.4)));
  });

  test("posts one signed QuoteLog per manufacturer: the sim's refusal with ok:false and reasons [AMOUNT]", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const q = await getQuotes(s.client, jobId);
    expect(q.every((e) => e.logTx?.startsWith("E-"))).toBe(true);

    const logs = (await s.board.events(0)).filter((e) => e.type === "QuoteLog");
    expect(logs).toHaveLength(2);
    const signer = s.client.account.address.toLowerCase();
    for (const log of logs) {
      const { signature, ...entry } = log.data as { signature: `0x${string}` } & Record<string, unknown>;
      const parsed = QuoteLogEntry.parse(entry);
      expect(parsed.signer).toBe(signer);
      expect(parsed.jobId).toBe(jobId);
      expect(await verifyMessage({ address: s.client.account.address, message: { raw: quoteLogDigest(parsed) }, signature })).toBe(true);
    }
    const by = Object.fromEntries(logs.map((l) => [(l.data as { manufacturer: string }).manufacturer, l.data]));
    expect(by[SIM_NAME]).toMatchObject({ ok: false, reasons: ["AMOUNT"], amount: String(SIM_QUOTED), expected: SIM_HONEST });
    expect(by[MILL_NAME]).toMatchObject({ ok: true, reasons: [], amount: String(MILL_PRICE), expected: MILL_PRICE });
  });

  test("before the job is finalized there is nothing to quote", async () => {
    const s = await setup();
    const { jobId } = await postJob(s.client, DRAFT, 300_000_000, DURATIONS);
    await expect(getQuotes(s.client, jobId)).rejects.toThrow(/not finalized/);
    expect((await s.board.events(0)).filter((e) => e.type === "QuoteLog")).toEqual([]);
  });

  test("a manufacturer that cannot be reached is reported, not fatal, and not logged as a verdict", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.intercept = async (url, init, next) => {
      if (isPrint(url, 8792)) throw new TypeError("fetch failed");
      return next(url, init);
    };
    const [mill, sim] = await getQuotes(s.client, jobId);
    expect(mill!.verdict?.ok).toBe(true);
    expect(sim).toMatchObject({ manufacturer: SIM_NAME, req: null, verdict: null });
    expect(sim!.error).toMatch(/fetch failed/);
    expect((await s.board.events(0)).filter((e) => e.type === "QuoteLog")).toHaveLength(1);
  });

  test("a second get_quotes in the same second does not fail because a signed log already exists", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    await getQuotes(s.client, jobId);
    const again = await getQuotes(s.client, jobId);
    expect(again[0]!.verdict?.ok).toBe(true);
    expect(again[0]!.logError).toMatch(/DUPLICATE_LOG/);
  });
});

describe("payAndPrint", () => {
  test("the cheapest quote is the cheater's: payAndPrint(sim) throws /unverified quote/ and makes no ledger transfer", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const before = s.api.ledger.balances();
    await expect(payAndPrint(s.client, jobId, SIM_NAME)).rejects.toThrow(/unverified quote/);
    await expect(payAndPrint(s.client, jobId, SIM_NAME)).rejects.toThrow(/AMOUNT/);
    expect(s.transfers()).toBe(0);
    expect(s.api.ledger.balances()).toEqual(before);
    expect((await s.board.getJob(jobId)).state).toBe("Finalized");
    expect(s.paid(s.client, `print:${jobId}`)).toBeUndefined();
  });

  test("payAndPrint(mill) pays exactly MILL_PRICE and the job reaches Printing", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const r = await payAndPrint(s.client, jobId, MILL_NAME);
    expect(r).toMatchObject({ jobId, manufacturer: MILL_NAME, amount: MILL_PRICE, status: "printing" });
    expect(s.transfers()).toBe(1);
    const tx = s.api.ledger.getTx(r.paymentRef)!;
    expect(tx).toMatchObject({ from: s.client.account.address.toLowerCase(), to: MILL, amount: MILL_PRICE });
    expect(r.transactionId).toBe(r.paymentRef);
    expect(r.printStatusLink).toBe(`http://api.test/jobs/${jobId}`);
    const job = await s.board.getJob(jobId);
    expect(job.state).toBe("Printing");
    expect(job.prints).toEqual([{ type: "PrintStarted", manufacturer: MILL, ref: r.paymentRef }]);
    // recorded: the job and the day's spending
    expect(s.paid(s.client, `print:${jobId}`)).toMatchObject({ amount: MILL_PRICE, ref: r.paymentRef });
    expect(Object.values(s.stateOf(s.client).spentByDay).at(-1)).toBe(300_000_000 + MILL_PRICE);
  });

  test("the same job is never paid twice: the second call fails and moves no money", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    await payAndPrint(s.client, jobId, MILL_NAME);
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/ALREADY_|already paid/i);
    await expect(payAndPrint(s.client, jobId, SIM_NAME)).rejects.toThrow();
    expect(s.transfers()).toBe(1);
  });

  test("Review Focus 4: a job the BudgetGuard already knows is paid is refused even when the manufacturer would quote it", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const fp = jobFingerprint(await s.board.getJob(jobId));
    s.client.budget.record(MILL_PRICE, jobId, "print", "L-earlier", fp); // e.g. paid in an earlier session whose retry timed out
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/ask the human/);
    expect(s.transfers()).toBe(0);
    expect((await s.board.getJob(jobId)).state).toBe("Finalized");
  });

  test("the paid set is on disk: a new kit process on the same home refuses too", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.client.budget.record(MILL_PRICE, jobId, "print", "L-earlier", jobFingerprint(await s.board.getJob(jobId)));
    const restarted = s.ctx(KEY_CLIENT, { home: s.homeOf(s.client) });
    await expect(payAndPrint(restarted, jobId, MILL_NAME)).rejects.toThrow(/ask the human/);
    expect(s.transfers()).toBe(0);
  });

  test("Review Focus 3: the card changed after get_quotes. payAndPrint asks again and pays the NEW correct amount, never the old one", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const [old] = await getQuotes(s.client, jobId);
    expect(old!.req!.amount).toBe(String(MILL_PRICE));
    const newCard: RateCard = { ...MILL_CARD, tiers: [{ ...MILL_CARD.tiers[0]!, engineering: MILL_CARD.tiers[0]!.engineering + 10_000_000 }] }; // the setup fee rises by 0.1 HBAR
    s.api.registry.setText(MILL_NAME, RATECARD, JSON.stringify(newCard));
    const r = await payAndPrint(s.client, jobId, MILL_NAME);
    const newPrice = price(newCard, { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 }, { order: DEFAULT_ORDER, rules: MILL_RULES }).total;
    expect(newPrice).toBe(MILL_PRICE + 10_000_000);
    expect(r.amount).toBe(newPrice);
    expect(s.api.ledger.getTx(r.paymentRef)!.amount).toBe(newPrice);
    expect(s.transfers()).toBe(1);
  });

  test("a manufacturer that replays the old (now stale) 402 is refused: CARD_STALE, nothing paid", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    let captured: Response | undefined;
    s.intercept = async (url, init, next) => {
      const res = await next(url, init);
      if (isPrint(url)) captured ??= res.clone();
      return res;
    };
    await getQuotes(s.client, jobId);
    s.api.registry.setText(MILL_NAME, RATECARD, JSON.stringify({ v: 1, base: 60_000_000, perCm2: 2_000_000, perHole: 100_000, perExtraLayer: 30_000_000 }));
    s.intercept = async (url, init, next) => (isPrint(url) ? captured!.clone() : next(url, init));
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/unverified quote.*CARD_STALE/);
    expect(s.transfers()).toBe(0);
  });

  test("the payee comes from the registry, not from the quote: a 402 naming another account is unverified (PAY_TO)", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.intercept = async (url, init, next) => {
      const res = await next(url, init);
      if (!isPrint(url) || res.status !== 402) return res;
      const required = decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!);
      required.accepts[0]!.payTo = ATTACKER;
      return new Response(res.body, { status: 402, headers: { "content-type": "application/json", [HEADERS.required]: encodeHeader(required) } });
    };
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/unverified quote.*PAY_TO/);
    expect(s.transfers()).toBe(0);
  });

  test("a quote for another job's board or layout is unverified (data is fetched from the board now, not trusted from the quote)", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.intercept = async (url, init, next) => {
      const res = await next(url, init);
      if (!isPrint(url) || res.status !== 402) return res;
      const required = decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!);
      (required.accepts[0]!.extra as { layoutHash: string }).layoutHash = `0x${"09".repeat(32)}`;
      return new Response(res.body, { status: 402, headers: { "content-type": "application/json", [HEADERS.required]: encodeHeader(required) } });
    };
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/unverified quote.*LAYOUT_HASH/);
    expect(s.transfers()).toBe(0);
  });

  test("the job's rules file is hash-checked: a doctored copy served by the API stops the payment (hash mismatch)", async () => {
    const s = await setup();
    const { jobId, rulesHash } = await s.finalizedJob();
    const other = { v: 1, layers: 1, minTrack: 50, minClearance: 50, minDrill: 90, edgeClearance: 110, maxWidth: 8000, maxHeight: 6000 }; // stricter, so the mill could still make it
    s.intercept = async (url, init, next) => (url.endsWith(`/files/${rulesHash}`) ? new Response(canonicalize(other)) : next(url, init));
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/hash mismatch/);
    expect(s.transfers()).toBe(0);
    const [mill] = await getQuotes(s.client, jobId);
    expect(mill!.verdict).toBeNull();
    expect(mill!.error).toMatch(/hash mismatch/);
  });

  test("a card change between the 402 and the paid retry: the retry is not honoured, the error says the payment was made, and the job is not paid twice", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.intercept = async (url, init, next) => {
      const sig = (init?.headers as Record<string, string> | undefined)?.[HEADERS.signature];
      if (isPrint(url) && sig) s.api.registry.setText(MILL_NAME, RATECARD, JSON.stringify({ v: 1, base: 60_000_000, perCm2: 2_000_000, perHole: 100_000, perExtraLayer: 30_000_000 }));
      return next(url, init);
    };
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/L-\d+.*ask the human|ask the human.*L-\d+/s);
    expect((await s.board.getJob(jobId)).state).toBe("Finalized"); // no print started
    expect(s.transfers()).toBe(1);
    s.intercept = null;
    // it was recorded as paid BEFORE the retry, so an automatic second attempt cannot pay again
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/ask the human/);
    expect(s.transfers()).toBe(1);
  });

  test("a manufacturer that is not in fabswarm.eth's list is refused before any request", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    let asked = false;
    s.intercept = async (url, init, next) => ((asked = asked || url.includes("/print")), next(url, init));
    await expect(payAndPrint(s.client, jobId, "evil.fabswarm.eth")).rejects.toThrow(/not a listed manufacturer/);
    expect(asked).toBe(false);
  });

  test("the budget: maxPerBoard 10000000 makes payAndPrint throw /ask the human/ with no transfer", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const tight = s.ctx(KEY_CLIENT, { policy: { maxPerBoard: 10_000_000 } });
    await expect(payAndPrint(tight, jobId, MILL_NAME)).rejects.toThrow(/ask the human/);
    expect(s.transfers()).toBe(0);
    expect((await s.board.getJob(jobId)).state).toBe("Finalized");
  });

  test("the daily cap applies too", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const capped = s.ctx(KEY_CLIENT, { policy: { maxPerDay: 50_000_000 } });
    await expect(payAndPrint(capped, jobId, MILL_NAME)).rejects.toThrow(/ask the human/);
    expect(s.transfers()).toBe(0);
  });

  test("an unreadable state file stops payment: the corrupt-state error is shown, nothing is paid, the file is untouched", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const home = s.homeOf(s.client);
    writeFileSync(join(home, "state.json"), "{ nope");
    const broken = s.ctx(KEY_CLIENT, { home });
    await expect(payAndPrint(broken, jobId, MILL_NAME)).rejects.toThrow(/corrupt/);
    expect(s.transfers()).toBe(0);
    expect(readFileSync(join(home, "state.json"), "utf8")).toBe("{ nope");
    // reading still works
    expect((await jobStatus(broken, jobId)).state).toBe("Finalized");
  });
});

describe("jobStatus, printStatus, budgetStatus", () => {
  test("jobStatus: state, submissions with their scores, winner", async () => {
    const s = await setup();
    const { jobId, reportHash, layoutHash } = await s.finalizedJob();
    const st = await jobStatus(s.client, jobId);
    expect(st).toMatchObject({ jobId, state: "Finalized", winner: D1, bounty: 300_000_000 });
    expect(st.submissions).toEqual([{ designer: D1, layoutHash, order: 1, score: { pass: true, areaMm2: 812, reportHash } }]);
  });

  test("jobStatus of an unknown job is an error naming the job", async () => {
    const s = await setup();
    await expect(jobStatus(s.client, 42)).rejects.toThrow(/NO_JOB/);
  });

  test("printStatus follows PrintStarted", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    expect(await printStatus(s.client, jobId)).toMatchObject({ state: "Finalized", printStarted: false, printDone: false, prints: [] });
    const paid = await payAndPrint(s.client, jobId, MILL_NAME);
    const ps = await printStatus(s.client, jobId);
    expect(ps).toMatchObject({ state: "Printing", printStarted: true, printDone: false, photoLink: null });
    expect(ps.prints).toEqual([{ type: "PrintStarted", manufacturer: MILL, ref: paid.paymentRef }]);
  });

  test("printStatus after PrintDone links the photo/manifest by hash", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    await payAndPrint(s.client, jobId, MILL_NAME);
    const photoHash = await s.files.put(new TextEncoder().encode("jpeg"));
    await s.board.markDone({ jobId, manufacturer: MILL, photoHash });
    const ps = await printStatus(s.client, jobId);
    expect(ps).toMatchObject({ state: "Done", printDone: true, photoHash, photoLink: `http://api.test/files/${photoHash}` });
  });

  test("budgetStatus: the limits, what was spent today, and per job", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    await payAndPrint(s.client, jobId, MILL_NAME);
    const b = budgetStatus(s.client);
    expect(b.policy).toEqual({ maxPerBoard: 200_000_000, maxPerDay: 1_000_000_000, maxBounty: 500_000_000, askHumanAbove: 200_000_000 });
    expect(b.spentToday).toBe(300_000_000 + MILL_PRICE);
    expect(b.remainingToday).toBe(1_000_000_000 - 300_000_000 - MILL_PRICE);
    expect(b.day).toBe("1970-01-01");
    expect(pick(b.perJob, `print:${jobId}`)).toMatchObject({ amount: MILL_PRICE });
    expect(pick(b.perJob, `bounty:${jobId}`)).toMatchObject({ amount: 300_000_000 });
  });
});

describe("doctor", () => {
  test("a healthy setup passes every check", async () => {
    const s = await setup();
    const d = await doctor(s.client);
    expect(d.checks.filter((c) => !c.ok)).toEqual([]);
    expect(d.ok).toBe(true);
    const names = d.checks.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(["api", "state", "registry", "funds", `manufacturer ${MILL_NAME}`, `manufacturer ${SIM_NAME}`, "verifier"]));
  });

  test("failures say what failed and how to fix it, and doctor itself never throws", async () => {
    const s = await setup();
    s.intercept = async (url, init, next) => {
      if (url.startsWith("http://localhost:8792")) throw new TypeError("fetch failed");
      return next(url, init);
    };
    const poor = s.ctx(`0x${"33".repeat(32)}` as Hex); // unfunded account
    const d = await doctor(poor);
    expect(d.ok).toBe(false);
    const sim = d.checks.find((c) => c.name === `manufacturer ${SIM_NAME}`)!;
    expect(sim.ok).toBe(false);
    expect(sim.detail).toMatch(/fetch failed/);
    expect(sim.fix).toBeTruthy();
    const funds = d.checks.find((c) => c.name === "funds")!;
    expect(funds.ok).toBe(false);
    expect(funds.fix).toMatch(/fund|faucet/i);
    expect(d.checks.find((c) => c.name === `manufacturer ${MILL_NAME}`)!.ok).toBe(true);
  });

  test("a corrupt state file shows up as a failed 'state' check with the file's path", async () => {
    const s = await setup();
    const home = s.homeOf(s.client);
    writeFileSync(join(home, "state.json"), "garbage");
    const broken = s.ctx(KEY_CLIENT, { home });
    const d = await doctor(broken);
    const st = d.checks.find((c) => c.name === "state")!;
    expect(st.ok).toBe(false);
    expect(st.detail).toContain(join(home, "state.json"));
    expect(d.ok).toBe(false);
  });
});
