// The PHASE-2 port swap, end to end: the same market as cycle.test.ts, but the job board is the JobBoard contract on a
// LOCAL anvil (EvmJobBoard) and every payment is a native transfer on that chain (ChainPayments /
// ChainPaymentVerifier). Files and the registry stay on the in-process local API. See chainMarket.ts for the wiring.
//
//   pnpm -F @fabswarm/e2e test                 the chain wiring with a fake pipeline (needs forge, anvil, solc; no Docker)
//   PCBX_DOCKER=1 pnpm -F @fabswarm/e2e test   also the whole cycle with the REAL pipeline image for every KiCad step
//
// Money is checked ON THE CHAIN, in wei, exactly: start - value sent + value received - gas, where gas is
// sum(gasUsed * effectiveGasPrice) over the receipts of every transaction the account sent. Gas is not zeroed
// (anvil's normal EIP-1559 base fee applies), so the test also proves that the fees are where we think they are.
//
//   PCBX_E2E_ENS=1 pnpm -F @fabswarm/e2e test   also the cycle with the registry on ENSv2, on a fork of Sepolia (ensFork.ts)
//
// NOT proven here: Hedera (Hashio, chain 296, tinybar/weibar split, hollow accounts, mirror node), x402 and its
// facilitator. Nothing is sent to a public network (the ENS test only READS Sepolia, through its fork).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { paymentMemo } from "@fabswarm/adapter-evm";
import { commitLayout, getQuotes, jobFingerprint, payAndPrint, postJob, requestVerification, revealLayout, type KitCtx } from "@fabswarm/agent-kit";
import {
  canonicalBytes, Draft, orderOf, price, RateCard, Report, RemoteError, Rules,
  type Address, type Hex, type PaymentRequirements,
} from "@fabswarm/core";
import { designOnce, type Strategy } from "@fabswarm/designers";
import { runPipeline, type RunOptions, type RunResult } from "@fabswarm/pipeline-client";
import { createHash } from "node:crypto";
import { buildContracts, chainMarket, cleanupTmp, START, tmp, U, type ChainMarket, type RunPipeline } from "./chainMarket.ts";

const IMAGE = process.env.PCBX_PIPELINE_IMAGE ?? "fabswarm-pipeline:dev";
const BOUNTY = 300_000_000;
const FEE = 10_000_000;
const DURATIONS = { commitMin: 1, revealMin: 1, scoreMin: 1 };
type DesignerId = "d1" | "d2" | "d3";
const DESIGNERS: { id: DesignerId; strategy: Strategy }[] = [{ id: "d1", strategy: "naive" }, { id: "d2", strategy: "greedy" }, { id: "d3", strategy: "llm" }];
const HASH = /^0x[0-9a-f]{64}$/;

beforeAll(() => buildContracts());
afterAll(() => cleanupTmp());

// ---------------------------------------------------------------------------------------------------------------------
// Pipelines

// The fake pipeline (as in packages/agent-kit/test/harness.ts): `verify` builds the report from its arguments and the
// features written into the fake layout file, `export` writes two fab files. Hashes always match, like the real image.
function fakePipeline(): RunPipeline {
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  return async (args: string[], opts: RunOptions): Promise<RunResult> => {
    if (args[0] === "verify") {
      const work = opts.mounts.find((m) => m.container === "/work")!.host;
      const layout = readFileSync(join(work, "layout.kicad_pcb"), "utf8");
      const features = JSON.parse(/features=(\{[^}]*\})/.exec(layout)![1]!) as Report["features"];
      const get = (flag: string) => args[args.indexOf(flag) + 1]!;
      const report: Report = {
        v: 1, jobId: Number(get("--job")), designer: get("--designer") as Address, layoutHash: get("--layout-hash") as Hex,
        draftHash: get("--draft-hash") as Hex, rulesHash: get("--rules-hash") as Hex, image: get("--image"),
        checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true },
        features, pass: true,
      };
      return { code: 0, stdout: canonicalBytes(report), stderr: "", timedOut: false };
    }
    if (args[0] === "export") {
      const out = opts.mounts.find((m) => m.container === "/out")!.host;
      writeFileSync(join(out, "board-B_Cu.gbr"), "G04 copper*");
      writeFileSync(join(out, "board.drl"), "M48");
      const manifest = { files: [{ name: "board-B_Cu.gbr", sha256: sha("G04 copper*") }, { name: "board.drl", sha256: sha("M48") }] };
      return { code: 0, stdout: new TextEncoder().encode(JSON.stringify(manifest)), stderr: "", timedOut: false };
    }
    throw new Error(`fake pipeline: unexpected command ${args[0]}`);
  };
}

// Distinct boards per designer, so the contract has a real minimum to find (d2 wins).
const FAKE_FEATURES: Record<DesignerId, Report["features"]> = {
  d1: { areaMm2: 1365, width: 4550, height: 3000, holes: 14, layers: 1 },
  d2: { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 },
  d3: { areaMm2: 900, width: 3600, height: 2500, holes: 14, layers: 1 },
};

function fakeLayout(id: DesignerId): string {
  const p = join(tmp(`fabswarm-chain-layout-${id}-`), "board.kicad_pcb");
  writeFileSync(p, `(kicad_pcb (fake ${id}) features=${JSON.stringify(FAKE_FEATURES[id])})`);
  return p;
}

// A stand-in for a language model (same as cycle.test.ts): largest part in a first column, the rest stacked in a second.
function scriptedLlm(): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    const prompt = (JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages.map((m) => m.content).join("\n");
    const parts = JSON.parse(prompt.split("\n").find((l) => l.startsWith("[{"))!) as { ref: string; x0: number; y0: number; w: number; h: number }[];
    const margin = Number(/at least (\d+) away/.exec(prompt)![1]);
    const gap = 300;
    const [first, ...rest] = [...parts].sort((a, b) => b.h - a.h || a.ref.localeCompare(b.ref));
    const col2 = margin + first!.w + gap;
    const placed = [{ ref: first!.ref, x: margin - first!.x0, y: margin - first!.y0, rot: 0, side: "B" }];
    let top = margin;
    for (const p of rest) {
      placed.push({ ref: p.ref, x: col2 - p.x0, y: top - p.y0, rot: 0, side: "B" });
      top += p.h + gap;
    }
    const width = col2 + Math.max(...rest.map((p) => p.w)) + margin;
    const height = Math.max(margin + first!.h, top - gap) + margin;
    const placement = { v: 1, board: { width, height }, parts: placed };
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(placement) } }] }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

// ---------------------------------------------------------------------------------------------------------------------
// The cycle, shared by the fake-pipeline and the real-pipeline tests

type Design = (d: { id: DesignerId; strategy: Strategy }, draft: Draft, rules: Rules, jobId: number) => Promise<{ layoutPath: string; areaMm2: number }>;

async function draftFor(m: ChainMarket): Promise<Draft> {
  const library = (await m.registry.getText("fabswarm.eth", "eth.fabswarm.library")) as Hex;
  return Draft.parse({
    v: 1, title: "Sensor breakout", library,
    parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }],
    nets: [{ name: "VCC", pins: ["J1.1", "R1.1"] }, { name: "LED_A", pins: ["R1.2", "D1.1"] }, { name: "GND", pins: ["J1.4", "D1.2"] }],
    limits: { maxWidth: 6000, maxHeight: 4000 },
  });
}

const entryOf = (ctx: KitCtx, kind: "bounty" | "verify" | "print", jobId: number) => {
  const hit = Object.entries(ctx.budget.state.paidJobs).find(([k]) => k.startsWith(`${kind}:${jobId}@`));
  if (!hit) throw new Error(`no ${kind} record for job ${jobId} in the kit state`);
  return hit[1];
};

// parallelVerify: the three designers ask for verification at the same time, so the verifier (maxConcurrent 2) sends
// postScore transactions from its one key concurrently (the nonce race fixed in adapter-evm's oneAtATime).
// afterQuotes: runs once the quotes are checked, before anything is paid (the ENS test changes the mill's card there).
async function runChainCycle(m: ChainMarket, design: Design, o: { parallelVerify?: boolean; afterQuotes?: (jobId: number) => Promise<void> } = {}): Promise<void> {
  const { by } = m;
  const lower = (a: string) => a.toLowerCase();
  const client = m.ctxOf("client");
  const draft = await draftFor(m);

  // ---- the client posts the job: the bounty goes INTO THE CONTRACT (①), deadlines from the chain's clock
  const posted = await postJob(client, draft, BOUNTY, DURATIONS);
  const { jobId, rules } = posted;
  expect(posted.txRef).toMatch(HASH);
  const postReceipt = await m.c.public.getTransactionReceipt({ hash: posted.txRef as Hex });
  const postBlock = await m.c.public.getBlock({ blockNumber: postReceipt.blockNumber });
  // The kit read now() = the latest block before its transaction, which is mined one block (1 s) later.
  expect(posted.commitDl, "deadlines come from the chain's latest block, not the wall clock").toBe(Number(postBlock.timestamp) - 1 + 60);
  expect(await m.balance(m.contract)).toBe(BigInt(BOUNTY) * U);
  expect(await m.reader.getJob(jobId)).toMatchObject({ jobId, client: lower(by("client").address), bounty: BOUNTY, state: "Commit", commitDl: posted.commitDl });

  // ---- three designers design and commit, each signing with its own key
  const ctxs = new Map(DESIGNERS.map((d) => [d.id, m.ctxOf(d.id)]));
  const designed = await Promise.all(
    DESIGNERS.map(async (d) => {
      const r = await design(d, draft, rules, jobId);
      await commitLayout(ctxs.get(d.id)!, jobId, r.layoutPath);
      return [d.id, r] as const;
    }),
  );
  const localArea = new Map(designed.map(([id, r]) => [id, r.areaMm2]));
  expect((await m.reader.getJob(jobId)).commits.sort()).toEqual(DESIGNERS.map((d) => lower(by(d.id).address)).sort());

  // ---- cross the commit deadline on the chain, reveal, pay the verifier (③) and get scored by it on chain
  await m.setTime(posted.commitDl);
  expect((await m.reader.getJob(jobId)).state).toBe("Reveal");
  for (const d of DESIGNERS) await revealLayout(ctxs.get(d.id)!, jobId);
  const verified = async (d: (typeof DESIGNERS)[number]) => {
    const { report } = await requestVerification(ctxs.get(d.id)!, jobId);
    expect(report.pass, d.id).toBe(true);
    expect(report.features.areaMm2, `${d.id}: the paid verdict equals the designer's own local check`).toBe(localArea.get(d.id));
  };
  if (o.parallelVerify) await Promise.all(DESIGNERS.map(verified));
  else for (const d of DESIGNERS) await verified(d);

  // ---- after the score deadline the client finalizes through the contract: the bounty goes to the winner (④)
  await m.setTime(posted.scoreDl);
  const { winner, txRef: finalizeTx } = await m.boardOf("client").finalize({ jobId, caller: by("client").address });
  const job = await m.reader.getJob(jobId);
  expect(job.state).toBe("Finalized");
  expect(job.scores).toHaveLength(3);
  const smallest = Math.min(...job.scores.filter((s) => s.pass).map((s) => s.areaMm2));
  expect(job.scores.find((s) => s.designer === winner)?.areaMm2).toBe(smallest);
  expect(await m.balance(m.contract)).toBe(0n);

  // ---- quotes: the sim is the cheapest and is refused with AMOUNT before any transaction to it exists
  const won = job.scores.find((s) => s.designer === winner)!;
  const winnerReport = Report.parse(JSON.parse(new TextDecoder().decode(await m.files.get(won.reportHash))));
  const card = async (name: string) => RateCard.parse(JSON.parse((await m.registry.getText(name, "eth.fabswarm.pcb.ratecard"))!));
  // The order is the job's own draft and the rules its rules file, both fetched by hash, as the client agent does.
  const ctx = {
    order: orderOf(Draft.parse(JSON.parse(new TextDecoder().decode(await m.files.get(job.draftHash))))),
    rules: Rules.parse(JSON.parse(new TextDecoder().decode(await m.files.get(job.rulesHash)))),
  };
  const MILL_PRICE = price(await card("mill.fabswarm.eth"), winnerReport.features, ctx).total;
  const SIM_HONEST = price(await card("sim.fabswarm.eth"), winnerReport.features, ctx).total;
  const quotes = await getQuotes(client, jobId);
  const q = (name: string) => quotes.find((x) => x.manufacturer === name)!;
  expect(q("mill.fabswarm.eth").verdict).toMatchObject({ ok: true, expected: MILL_PRICE });
  expect(q("sim.fabswarm.eth").verdict).toMatchObject({ ok: false, reasons: ["AMOUNT"], expected: SIM_HONEST });
  expect(q("sim.fabswarm.eth").amount).toBe(String(Math.round(SIM_HONEST * 1.4)));
  expect(Number(q("sim.fabswarm.eth").amount)).toBeLessThan(Number(q("mill.fabswarm.eth").amount));
  expect(q("mill.fabswarm.eth").req?.payTo).toBe(lower(by("mill").address));
  // SWAP GAP (reported): the signed QuoteLog is posted to the local API, which checks the job on ITS OWN (local) board,
  // where this chain job does not exist. The kit keeps going and records why.
  for (const name of ["mill.fabswarm.eth", "sim.fabswarm.eth"]) {
    expect(q(name).logTx, name).toBeUndefined();
    expect(q(name).logError, name).toMatch(/NO_JOB/);
  }
  const toSim = (txs: { from: string; to: string | null }[]) => txs.filter((t) => t.to === lower(by("sim").address) || t.from === lower(by("sim").address));
  expect(toSim(await m.history()), "no transaction to the sim before it was refused").toEqual([]);
  await expect(payAndPrint(client, jobId, "sim.fabswarm.eth")).rejects.toThrow(/unverified quote/);
  expect(toSim(await m.history()), "no transaction to the sim after it was refused").toEqual([]);

  if (o.afterQuotes) await o.afterQuotes(jobId);

  // ---- pay the honest mill (②) on chain; it marks printing on chain, exports, and marks done on chain
  const bought = await payAndPrint(client, jobId, "mill.fabswarm.eth");
  expect(bought.amount).toBe(MILL_PRICE);
  expect(bought.paymentRef).toMatch(HASH);
  expect(bought.transactionId).toBe(bought.paymentRef);
  await m.mill.settled();
  const done = await m.reader.getJob(jobId);
  expect(done.state).toBe("Done");
  expect(done.prints.map((p) => p.type)).toEqual(["PrintStarted", "PrintDone"]);
  expect(done.prints[0]).toEqual({ type: "PrintStarted", manufacturer: lower(by("mill").address), ref: bought.paymentRef });
  const manifest = JSON.parse(new TextDecoder().decode(await m.files.get(bought.manifestHash as Hex))) as { files: { name: string }[] };
  expect(manifest.files.map((f) => f.name).some((n) => n.endsWith(".drl"))).toBe(true);
  expect(manifest.files.map((f) => f.name).some((n) => n.endsWith("B_Cu.gbr"))).toBe(true);

  // ---- the chain's history: every transaction, who sent it, to whom, what it carried, what it cost
  const txs = await m.history();
  expect(txs.filter((t) => t.status !== "success"), "no reverted transaction anywhere in the cycle").toEqual([]);
  const contract = lower(m.contract);
  const fees = (id: Parameters<typeof by>[0]) => m.feesOf(txs, by(id).address);
  expect(toSim(txs)).toEqual([]);
  expect(new Set(txs.map((t) => t.to))).toEqual(new Set([contract, lower(by("verifier").address), lower(by("mill").address)]));
  expect(txs.filter((t) => t.to === contract)).toHaveLength(13); // postJob, 3 commits, 3 reveals, 3 scores, finalize, markPrinting, markDone

  // Every payment reference is a real, successful transaction on this chain, carrying exactly what was paid.
  const tx = (h: string) => {
    const t = txs.find((x) => x.hash === h.toLowerCase());
    if (!t) throw new Error(`${h} is not a transaction on this chain`);
    return t;
  };
  const bountyRec = entryOf(client, "bounty", jobId);
  expect(bountyRec).toMatchObject({ status: "paid", ref: posted.txRef, amount: BOUNTY, fp: jobFingerprint(job) });
  expect(tx(posted.txRef)).toMatchObject({ from: lower(by("client").address), to: contract, value: BigInt(BOUNTY) * U });
  expect(tx(finalizeTx)).toMatchObject({ from: lower(by("client").address), to: contract, value: 0n });
  for (const d of DESIGNERS) {
    const rec = entryOf(ctxs.get(d.id)!, "verify", jobId);
    expect(rec, d.id).toMatchObject({ status: "paid", amount: FEE, fp: jobFingerprint(job) });
    expect(tx(rec.ref!), d.id).toMatchObject({ from: lower(by(d.id).address), to: lower(by("verifier").address), value: BigInt(FEE) * U, input: paymentMemo(rec.req as unknown as PaymentRequirements) });
  }
  const printRec = entryOf(client, "print", jobId);
  expect(printRec).toMatchObject({ status: "paid", ref: bought.paymentRef, amount: MILL_PRICE, fp: jobFingerprint(job) });
  expect(tx(bought.paymentRef)).toMatchObject({ from: lower(by("client").address), to: lower(by("mill").address), value: BigInt(MILL_PRICE) * U, input: paymentMemo(printRec.req as unknown as PaymentRequirements) });
  for (const ref of [posted.txRef, finalizeTx, bought.paymentRef, ...DESIGNERS.map((d) => entryOf(ctxs.get(d.id)!, "verify", jobId).ref!)]) {
    const r = await m.c.public.getTransactionReceipt({ hash: ref as Hex });
    expect(r.status, ref).toBe("success");
  }

  // ---- the board's events: the full timeline, in order, each with its transaction
  const events = await m.reader.events(0);
  expect(events.map((e) => e.type)).toEqual([
    "JobPosted", "Committed", "Committed", "Committed", "Revealed", "Revealed", "Revealed", "Scored", "Scored", "Scored", "Finalized", "PrintStarted", "PrintDone",
  ]);
  for (let i = 1; i < events.length; i++) {
    expect(events[i]!.seq, "seq strictly increasing").toBeGreaterThan(events[i - 1]!.seq);
    expect(events[i]!.ts, "ts never goes back").toBeGreaterThanOrEqual(events[i - 1]!.ts);
  }
  for (const e of events) {
    expect(e.jobId).toBe(jobId);
    const ref = String(e.data.txRef);
    expect(tx(ref).to, `${e.type} came from a transaction to the contract`).toBe(contract);
    expect((await m.c.public.getTransactionReceipt({ hash: ref as Hex })).status).toBe("success");
  }
  expect(events[0]!.data).toMatchObject({ bounty: BOUNTY, client: lower(by("client").address), commitDl: posted.commitDl, revealDl: posted.revealDl, scoreDl: posted.scoreDl });
  expect(events.find((e) => e.type === "Finalized")!.data).toMatchObject({ winner, bounty: BOUNTY, caller: lower(by("client").address), txRef: finalizeTx });
  expect(events.find((e) => e.type === "PrintStarted")!.data).toMatchObject({ manufacturer: lower(by("mill").address), paymentRef: bought.paymentRef });
  expect(events.find((e) => e.type === "PrintDone")!.data).toMatchObject({ manufacturer: lower(by("mill").address), photoHash: bought.manifestHash });
  // Nothing went through the local ledger or the local board: their history is empty.
  expect(await m.api.board.events(0)).toEqual([]);
  expect(m.api.ledger.balances()).toEqual([]);

  // ---- every wei accounted for, on the chain
  expect(fees("client") > 0n, "gas is real: the client paid some").toBe(true);
  expect(await m.balance(by("client").address)).toBe(START.client * U - BigInt(BOUNTY + MILL_PRICE) * U - fees("client"));
  for (const d of DESIGNERS) {
    const award = lower(by(d.id).address) === winner ? BigInt(BOUNTY) * U : 0n;
    expect(await m.balance(by(d.id).address), d.id).toBe(START[d.id] * U - BigInt(FEE) * U - fees(d.id) + award);
  }
  expect(await m.balance(by("verifier").address)).toBe(START.verifier * U + 3n * BigInt(FEE) * U - fees("verifier"));
  expect(await m.balance(by("mill").address)).toBe(START.mill * U + BigInt(MILL_PRICE) * U - fees("mill"));
  expect(fees("sim")).toBe(0n);
  expect(await m.balance(by("sim").address)).toBe(0n);
  expect(await m.balance(m.contract)).toBe(0n);

  const gwei = (w: bigint) => `${Number(w) / 1e9} gwei`;
  console.log(
    `chain e2e: areas ${job.scores.map((x) => `${x.areaMm2}mm2`).join(", ")}; winner ${won.areaMm2}mm2; mill ${MILL_PRICE} paid in ${bought.paymentRef.slice(0, 10)}; ` +
      `sim quoted ${q("sim.fabswarm.eth").amount} (honest ${SIM_HONEST}) refused; ${txs.length} txs; gas client ${gwei(fees("client"))}, verifier ${gwei(fees("verifier"))}, mill ${gwei(fees("mill"))}`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------

describe("the market on a local EVM chain (fake pipeline, no Docker)", () => {
  let m: ChainMarket | undefined;
  afterEach(async () => {
    await m?.stop();
    m = undefined;
  });

  test("posts, competes, verifies, refuses the cheater, pays the mill and prints, with every wei on chain accounted for", async () => {
    m = await chainMarket({ runPipeline: fakePipeline(), image: "fabswarm-pipeline:test" });
    await runChainCycle(m, async (d) => ({ layoutPath: fakeLayout(d.id), areaMm2: FAKE_FEATURES[d.id].areaMm2 }), { parallelVerify: true });
  });
});

// Issue #12: the same cycle with every name, rule, rate card and address read from ENSv2 (a Sepolia fork set up by the
// real setup plan), then the mill changes its rate card ON ENS: a quote made on the old card is refused CARD_STALE by
// the client's own check, and a fresh quote names the new block.
describe.skipIf(!process.env.PCBX_E2E_ENS)("the market with the registry on ENS (a Sepolia fork; fake pipeline, no Docker)", () => {
  let m: ChainMarket | undefined;
  afterEach(async () => {
    await m?.stop();
    m = undefined;
  });

  test("names, rules and rate cards come from ENS; a quote on the mill's old card is refused CARD_STALE", { timeout: 600_000 }, async () => {
    m = await chainMarket({ runPipeline: fakePipeline(), image: "fabswarm-pipeline:test", ens: true });
    const market = m;
    const ens = market.ens!;
    const MILL = "mill.fabswarm.eth";
    const CARD = "eth.fabswarm.pcb.ratecard";
    // What the market reads is what the setup plan wrote on ENS: the agents' own addresses and the seed's records.
    expect(await market.registry.getAddress(MILL)).toBe(market.by("mill").address);
    expect(await market.registry.getText(MILL, "eth.fabswarm.hedera-account")).toBe(market.by("mill").address);
    const firstCard = (await market.registry.getText(MILL, CARD))!;
    const [v1] = await market.registry.textHistory(MILL, CARD);
    expect(v1!.block).toBeGreaterThanOrEqual(Number(ens.fromBlock));

    // Keep the mill's last quote (its 402) exactly as served, to replay it later.
    let last: { status: number; headers: [string, string][]; body: string } | null = null;
    const millOrigin = "http://localhost:8791";
    market.serve(millOrigin, {
      request: async (url, init) => {
        const r = await market.mill.app.request(url, init);
        if (r.status === 402) last = { status: r.status, headers: [...r.headers], body: await r.clone().text() };
        return r;
      },
    });

    await runChainCycle(market, async (d) => ({ layoutPath: fakeLayout(d.id), areaMm2: FAKE_FEATURES[d.id].areaMm2 }), {
      afterQuotes: async (jobId) => {
        const client = market.ctxOf("client");
        expect(last, "the mill's quote was captured").not.toBeNull();
        // The mill publishes its card again, signed by its own key on its own resolver: a new version, a new block.
        const { block } = await ens.publish(market.by("mill"), CARD, firstCard);
        expect(block).toBeGreaterThan(v1!.block);
        expect(await market.registry.currentBlock(MILL, CARD)).toBe(block);
        expect((await market.registry.textHistory(MILL, CARD)).map((h) => h.block)).toEqual([v1!.block, block]);

        // A quote on the old card, replayed as it was served: the client's check refuses it, and nothing is paid.
        const old = last!;
        const restore = market.serve(millOrigin, { request: () => new Response(old.body, { status: old.status, headers: old.headers }) });
        const stale = (await getQuotes(client, jobId)).find((x) => x.manufacturer === MILL)!;
        restore();
        expect((stale.req?.extra as { rateCardBlock?: number } | undefined)?.rateCardBlock, "the replayed quote names the old card's block").toBe(v1!.block);
        expect(stale.verdict?.ok, stale.error).toBe(false);
        expect(stale.verdict?.reasons).toContain("CARD_STALE");

        // A fresh quote names the new block and passes (the card's content, and so the price, did not change).
        const fresh = (await getQuotes(client, jobId)).find((x) => x.manufacturer === MILL)!;
        expect(fresh.verdict, fresh.error).toMatchObject({ ok: true });
        expect((fresh.req?.extra as { rateCardBlock?: number } | undefined)?.rateCardBlock).toBe(block);
      },
    });
  });
});

// Timing differences the swap introduces. A local board decides "is the deadline past?" and applies the action at the
// same clock reading. On a chain the reading is the LATEST block, and the action lands in a LATER block (here exactly
// one second later per block), so a check that passes one block before a deadline can be overtaken by it.
describe("deadline races that exist only on the chain (fake pipeline, no Docker)", () => {
  let m: ChainMarket | undefined;
  afterEach(async () => {
    await m?.stop();
    m = undefined;
  });

  async function postedJob(market: ChainMarket) {
    const client = market.ctxOf("client");
    return postJob(client, await draftFor(market), BOUNTY, DURATIONS);
  }

  test("a commit sent when the board says Commit, one block before the deadline, is refused (COMMIT_CLOSED) and costs nothing", async () => {
    m = await chainMarket({ runPipeline: fakePipeline(), image: "fabswarm-pipeline:test" });
    const { jobId, commitDl } = await postedJob(m);
    await m.setTime(commitDl - 1);
    expect((await m.reader.getJob(jobId)).state, "the view, from the latest block, still says Commit").toBe("Commit");
    const d1 = m.ctxOf("d1");
    const head = await m.c.public.getBlockNumber();
    const balance = await m.balance(m.by("d1").address);
    const err = await commitLayout(d1, jobId, fakeLayout("d1")).catch((e: unknown) => e);
    // The adapter simulates first, and anvil simulates in the NEXT block (timestamp = commitDl), so the rule fires before
    // anything is sent: no transaction, no gas. (A node that simulates at the latest block would let it through to a
    // mined revert that costs gas; EvmJobBoard then reports the same code with the tx hash.)
    expect(err).toBeInstanceOf(RemoteError);
    expect(err).toMatchObject({ code: "COMMIT_CLOSED", status: 409 });
    expect(await m.c.public.getBlockNumber()).toBe(head);
    expect(await m.balance(m.by("d1").address)).toBe(balance);
  });

  // On a chain the fee payment itself is a block and postScore is another, so a designer asking one or two blocks before
  // the score deadline used to pay the fee and then be refused SCORE_CLOSED (the fee lost). The verifier now refuses to
  // QUOTE inside its safety margin (default 20 s), so nothing is charged. Found by the first version of this test.
  test.each([1, 2])("a designer who asks the verifier %i block(s) before the score deadline is refused BEFORE any fee is taken", async (early) => {
    m = await chainMarket({ runPipeline: fakePipeline(), image: "fabswarm-pipeline:test" });
    const { jobId, commitDl, scoreDl } = await postedJob(m);
    const d1 = m.ctxOf("d1");
    await commitLayout(d1, jobId, fakeLayout("d1"));
    await m.setTime(commitDl);
    await revealLayout(d1, jobId);
    await m.setTime(scoreDl - early);
    const verifierBefore = await m.balance(m.by("verifier").address);
    const designerBefore = await m.balance(m.by("d1").address);
    const head = await m.c.public.getBlockNumber();
    await expect(requestVerification(d1, jobId)).rejects.toThrow(/SCORE_CLOSED/);
    expect(await m.balance(m.by("verifier").address), "no fee reached the verifier").toBe(verifierBefore);
    expect(await m.balance(m.by("d1").address), "the designer paid nothing").toBe(designerBefore);
    expect(await m.c.public.getBlockNumber(), "no transaction was sent").toBe(head);
    expect((await m.reader.getJob(jobId)).scores).toEqual([]);
  });
});

describe.skipIf(!process.env.PCBX_DOCKER)("the market on a local EVM chain with the REAL pipeline", () => {
  let m: ChainMarket | undefined;
  afterEach(async () => {
    await m?.stop();
    m = undefined;
  });

  test("posts, competes, verifies, refuses the cheater, pays the mill and prints, with every wei on chain accounted for", async () => {
    m = await chainMarket({ runPipeline, image: IMAGE });
    const market = m;
    await runChainCycle(market, async (d, draft, rules, jobId) => {
      const r = await designOnce(d.strategy, draft, rules, tmp(`fabswarm-chain-${d.id}-work-`), {
        runPipeline, image: IMAGE, jobId, designer: market.by(d.id).address, llm: { baseUrl: "http://llm.test/v1", model: "scripted", fetch: scriptedLlm() },
      });
      expect(r, `${d.id} (${d.strategy}) found a passing layout`).not.toBeNull();
      return { layoutPath: r!.layoutPath, areaMm2: r!.report.features.areaMm2 };
    });
  });
});
