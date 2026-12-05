// Client (buyer) tools, HLD 11.6: post a job, collect and verify quotes, pay the honest manufacturer.
//
// The one rule: never pay an unverified quote. payAndPrint therefore never uses a quote it was shown earlier: it asks
// the manufacturer again, then re-reads everything verifyQuote needs from the API and the registry NOW, and pays only a
// quote that verifies, within budget. The API and the manufacturer are untrusted; the registry is the root of trust.
import {
  canonicalBytes, effectivePrice, hashBytes, hashJson, mergeRules, orderOf, quoteLogDigest, ratingAverage, RateCard, Draft, Rules, verifyQuote,
  type Address, type Hex, type JobView, type PaymentRequirements, type RatingScore, type QuoteLogEntry, type QuoteRequirements, type QuoteVerdict,
} from "@fabswarm/core";
import { assetOf, DEFAULT_NETWORK, fetchOf, lowerAddress, networkOf, nowOf, type KitCtx } from "./ctx.ts";
import { jobFingerprint, paidKey, pendingBountyKey } from "./budget.ts";
import { askForQuote, provablyNotPaid, purchase, QuoteRefused, type Quoted } from "./paid.ts";

// Where a ctx has no network or asset of its own (see ctx.ts), quotes must name these.
export { DEFAULT_ASSET as ASSET, DEFAULT_NETWORK as NETWORK } from "./ctx.ts";
export const ROOT_NAME = "fabswarm.eth";
export const K = {
  manufacturers: "eth.fabswarm.manufacturers",
  rules: "eth.fabswarm.pcb.rules",
  ratecard: "eth.fabswarm.pcb.ratecard",
  payee: "eth.fabswarm.hedera-account",
  endpoint: "agent-endpoint[web]",
  library: "eth.fabswarm.library",
} as const;

const text = new TextDecoder();
// A link to a transaction, only when the ctx has chain-aware links; otherwise nothing is added.
export const txLinkOf = (ctx: KitCtx, ref: string): { txLink?: string } => (ctx.links ? { txLink: ctx.links.tx(ref) } : {});
const paymentLinkOf = (ctx: KitCtx, ref: string): { paymentLink?: string } => (ctx.links ? { paymentLink: ctx.links.tx(ref) } : {});
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function parseJson(s: string | null | undefined): unknown {
  if (s == null) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

export async function listedManufacturers(ctx: KitCtx): Promise<string[]> {
  const raw = parseJson(await ctx.ports.registry.getText(ROOT_NAME, K.manufacturers));
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((n) => typeof n === "string")) {
    throw new Error(`the registry has no usable ${K.manufacturers} list on ${ROOT_NAME}`);
  }
  return raw as string[];
}

export async function endpointOf(ctx: KitCtx, name: string): Promise<string> {
  const url = await ctx.ports.registry.getText(name, K.endpoint);
  if (!url) throw new Error(`${name} has no ${K.endpoint} record in the registry`);
  return url.replace(/\/+$/, "");
}

// ---- postJob

export interface PostJobResult {
  jobId: number;
  txRef: string;
  rules: Rules;
  draftHash: Hex;
  rulesHash: Hex;
  commitDl: number;
  revealDl: number;
  scoreDl: number;
  txLink?: string; // an explorer link to txRef, when the ctx has links
}

export async function postJob(
  ctx: KitCtx,
  draftInput: Draft,
  bountyTinybar: number,
  durations: { commitMin: number; revealMin: number; scoreMin: number },
): Promise<PostJobResult> {
  const parsed = Draft.safeParse(draftInput);
  if (!parsed.success) throw new Error(`invalid draft: ${parsed.error.issues.map((i) => `${i.path.join(".") || "draft"}: ${i.message}`).join("; ")}`);
  const draft = parsed.data;
  if (!Number.isSafeInteger(bountyTinybar) || bountyTinybar <= 0) throw new Error(`bounty must be a positive integer of tinybars, got ${bountyTinybar}`);
  for (const k of ["commitMin", "revealMin", "scoreMin"] as const) {
    if (!Number.isSafeInteger(durations[k]) || durations[k] <= 0) throw new Error(`durations.${k} must be a positive whole number of minutes, got ${durations[k]}`);
  }
  const library = await ctx.ports.registry.getText(ROOT_NAME, K.library);
  if (library && library.toLowerCase() !== draft.library) throw new Error(`draft.library must be ${library} (the pinned footprint library in the registry), got ${draft.library}`);

  const names = await listedManufacturers(ctx);
  const mfrRules = await Promise.all(
    names.map(async (n) => {
      const r = Rules.safeParse(parseJson(await ctx.ports.registry.getText(n, K.rules)));
      if (!r.success) throw new Error(`${n} has no valid ${K.rules} record`);
      return r.data;
    }),
  );
  const rules = mergeRules(mfrRules, draft.limits);

  const draftHash = hashJson(draft);
  const rulesHash = hashJson(rules);
  const [gotDraft, gotRules] = [await ctx.ports.files.put(canonicalBytes(draft)), await ctx.ports.files.put(canonicalBytes(rules))];
  if (gotDraft !== draftHash || gotRules !== rulesHash) throw new Error("hash mismatch: the API stored the draft or rules under a different hash than keccak256 of their canonical bytes");

  const now = nowOf(ctx);
  const commitDl = now + durations.commitMin * 60;
  const revealDl = commitDl + durations.revealMin * 60;
  const scoreDl = revealDl + durations.scoreMin * 60;
  // Reserved (checked and claimed in one synchronous step, saved) BEFORE the bounty is locked, so parallel post_job calls
  // cannot together exceed the daily limit.
  const reservation = ctx.budget.reserve(bountyTinybar, 0, "bounty", pendingBountyKey());
  let posted: { jobId: number; txRef: string };
  try {
    posted = await ctx.ports.board.postJob({ client: lowerAddress(ctx), draftHash, rulesHash, bounty: bountyTinybar, commitDl, revealDl, scoreDl });
  } catch (e) {
    if (provablyNotPaid(e)) {
      ctx.budget.release(reservation); // the board refused: no bounty was locked
      throw e;
    }
    throw new Error(`The job may have been posted (its bounty ${bountyTinybar} tinybars may be locked): ${errMsg(e)}. The bounty stays reserved in the kit's state; check the job board before posting again, and ask the human.`);
  }
  const { jobId, txRef } = posted;
  // Keyed by the job INSTANCE (the same fields the board will report back), so a bounty of an earlier database's job with
  // this number is neither overwritten nor confused with this one.
  const fp = jobFingerprint({ client: lowerAddress(ctx), draftHash, rulesHash, bounty: bountyTinybar, commitDl, revealDl, scoreDl });
  ctx.budget.rekey(reservation, paidKey("bounty", jobId, fp), { status: "paid", ref: txRef, fp });
  return { jobId, txRef, rules, draftHash, rulesHash, commitDl, revealDl, scoreDl, ...txLinkOf(ctx, txRef) };
}

// ---- quotes

export interface QuoteEntry {
  manufacturer: string;
  amount: string | null; // as quoted
  req: QuoteRequirements | null;
  verdict: QuoteVerdict | null; // null when the manufacturer gave no quote; then `error` says why
  error?: string;
  logTx?: string; // the signed QuoteLog's event reference
  logError?: string;
  // getQuotes always sets the two fields below (optional only so entries built elsewhere, e.g. the website's, still type-check).
  // On-chain reputation (ctx.ratings): the bounty-weighted average (null = nobody rated it yet, counted as neutral 3) and how
  // many jobs rated it. null when the kit has no ratings contract, or its address or score could not be read (ratingError).
  rating?: { average: number | null; count: number } | null;
  ratingError?: string;
  // The amount the quotes are compared by: the quote weighed by the rating (core effectivePrice, at most 10% either way). The
  // client still PAYS `amount`. Equal to amount without a rating; null when there is no quote.
  effectiveAmount?: number | null;
}

// A manufacturer's on-chain record, read from ctx.ratings for the address its registry name points at.
export async function manufacturerRating(ctx: KitCtx, manufacturer: string): Promise<{ rating: QuoteEntry["rating"]; score: RatingScore | null; ratingError?: string }> {
  if (!ctx.ratings) return { rating: null, score: null };
  try {
    const subject = await ctx.ports.registry.getAddress(manufacturer);
    if (!subject) return { rating: null, score: null, ratingError: `${manufacturer} has no address in the registry` };
    const score = await ctx.ratings.scoreOf(subject.toLowerCase() as Address, "manufacturer");
    return { rating: { average: ratingAverage(score), count: score.count }, score };
  } catch (e) {
    return { rating: null, score: null, ratingError: `rating not read: ${errMsg(e)}` };
  }
}

function winnerOf(job: JobView): { layoutHash: Hex; reportHash: Hex } {
  if (!["Finalized", "Printing", "Done"].includes(job.state) || !job.winner) throw new Error(`job ${job.jobId} is not finalized (state ${job.state}): no winner to print yet`);
  const w = job.winner.toLowerCase();
  const reveal = job.reveals.find((r) => r.designer.toLowerCase() === w);
  const score = job.scores.find((s) => s.designer.toLowerCase() === w);
  if (!reveal || !score) throw new Error(`job ${job.jobId} has a winner but no reveal or score for them on the board`);
  return { layoutHash: reveal.layoutHash, reportHash: score.reportHash };
}

async function fetchChecked(ctx: KitCtx, hash: Hex, what: string): Promise<Uint8Array> {
  const bytes = await ctx.ports.files.get(hash);
  if (hashBytes(bytes) !== hash.toLowerCase()) throw new Error(`hash mismatch: the ${what} file served for ${hash} does not hash to it`);
  return bytes;
}

// Ask `manufacturer` for a fresh 402 for this job and verify it against data fetched right now.
async function freshQuote(ctx: KitCtx, jobId: number, manufacturer: string): Promise<{ req: QuoteRequirements; verdict: QuoteVerdict; payee: string }> {
  const [endpoint, job] = [await endpointOf(ctx, manufacturer), await ctx.ports.board.getJob(jobId)];
  const winner = winnerOf(job);
  const raw = await askForQuote(ctx, manufacturer, `${endpoint}/print`, { jobId });
  const req = raw as QuoteRequirements;

  // Everything verifyQuote needs is read now, from the board, the file store and the registry; nothing comes from the quote.
  const block = (raw as { extra?: { rateCardBlock?: unknown } } | null)?.extra?.rateCardBlock;
  const [reportBytes, rulesBytes, draftBytes, history, currentBlock, payee, mfrRulesText] = await Promise.all([
    ctx.ports.files.get(winner.reportHash),
    fetchChecked(ctx, job.rulesHash, "rules"),
    fetchChecked(ctx, job.draftHash, "draft"),
    ctx.ports.registry.textHistory(manufacturer, K.ratecard),
    ctx.ports.registry.currentBlock(manufacturer, K.ratecard),
    ctx.ports.registry.getText(manufacturer, K.payee),
    ctx.ports.registry.getText(manufacturer, K.rules),
  ]);
  const jobRules = Rules.safeParse(parseJson(text.decode(rulesBytes)));
  if (!jobRules.success) throw new Error(`job ${jobId}'s rules file is not valid rules`);
  // The order being bought is the draft's (hash-checked above), never anything the quote says.
  const draft = Draft.safeParse(parseJson(text.decode(draftBytes)));
  if (!draft.success) throw new Error(`job ${jobId}'s draft file is not a valid draft`);
  const mfrRules = Rules.safeParse(parseJson(mfrRulesText));
  if (!mfrRules.success) throw new Error(`${manufacturer} has no valid ${K.rules} record, so a quote from it cannot be checked`);
  if (!payee) throw new Error(`${manufacturer} has no ${K.payee} record, so its payee cannot be checked`);
  const cardEntry = typeof block === "number" ? history.find((h) => h.block === block) : undefined;
  const card = cardEntry ? RateCard.safeParse(parseJson(cardEntry.value)) : null;

  const verdict = verifyQuote({
    req, jobId, expectedNetwork: networkOf(ctx), expectedAsset: assetOf(ctx), winner, reportBytes,
    cardAtBlock: card?.success ? card.data : null, currentBlock, expectedPayTo: payee, jobRules: jobRules.data, mfrRules: mfrRules.data,
    order: orderOf(draft.data),
  });
  return { req, verdict, payee };
}

// What a purchase takes from a fresh quote. `payee` is the registry's account for the manufacturer, read by freshQuote and already
// compared with the quote's payTo; a signing port (x402) pays ONLY to it, so it must reach purchase() (it did not once: PAY_TO refused).
export function quotedFrom(fresh: { req: QuoteRequirements; verdict: QuoteVerdict; payee: string }): Quoted {
  const { req, verdict } = fresh;
  return {
    req: req as PaymentRequirements,
    problems: verdict.ok ? [] : verdict.reasons,
    detail: ` (quoted ${req.amount}, recomputed from its own published rate card: ${verdict.expected})`,
    payee: fresh.payee,
  };
}

export async function getQuotes(ctx: KitCtx, jobId: number): Promise<QuoteEntry[]> {
  winnerOf(await ctx.ports.board.getJob(jobId)); // not finalized: say so once, not once per manufacturer
  const out: QuoteEntry[] = [];
  for (const manufacturer of await listedManufacturers(ctx)) {
    let entry: QuoteEntry;
    try {
      const { req, verdict } = await freshQuote(ctx, jobId, manufacturer);
      const amount = typeof req.amount === "string" ? req.amount : null;
      const r = await manufacturerRating(ctx, manufacturer);
      entry = {
        manufacturer, amount, req, verdict, rating: r.rating, ...(r.ratingError ? { ratingError: r.ratingError } : {}),
        effectiveAmount: amount === null || !Number.isFinite(Number(amount)) ? null : effectivePrice(Number(amount), r.score),
      };
    } catch (e) {
      out.push({ manufacturer, amount: null, req: null, verdict: null, error: errMsg(e), rating: null, effectiveAmount: null });
      continue;
    }
    try {
      entry.logTx = await postQuoteLog(ctx, jobId, entry);
    } catch (e) {
      entry.logError = errMsg(e);
    }
    out.push(entry);
  }
  return out;
}

async function postQuoteLog(ctx: KitCtx, jobId: number, e: QuoteEntry): Promise<string> {
  const v = e.verdict!;
  const entry: QuoteLogEntry = {
    jobId, manufacturer: e.manufacturer, ok: v.ok, amount: (e.amount ?? "").slice(0, 40), expected: v.expected, reasons: v.reasons,
    signer: lowerAddress(ctx), ts: nowOf(ctx),
  };
  const signature = await ctx.account.signMessage({ message: { raw: quoteLogDigest(entry) } });
  const res = await fetchOf(ctx)(`${ctx.apiUrl.replace(/\/+$/, "")}/logs/quote`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...entry, signature }),
  });
  const body = (await res.json().catch(() => ({}))) as { txRef?: string; code?: string };
  if (!res.ok || !body.txRef) throw new Error(`quote log refused: ${body.code ?? res.status}`);
  return body.txRef;
}

// ---- payAndPrint

export interface PrintPurchase {
  jobId: number;
  manufacturer: string;
  amount: number;
  paymentRef: string;
  transactionId: string | null;
  status: string;
  printStatusLink: string;
  paymentLink?: string; // an explorer link to paymentRef, when the ctx has links
  manifestHash: string | null;
  resumed: boolean; // an earlier payment was delivered by this call; nothing new was paid
  warning?: string;
}

export async function payAndPrint(ctx: KitCtx, jobId: number, manufacturer: string): Promise<PrintPurchase> {
  if (!(await listedManufacturers(ctx)).includes(manufacturer)) throw new Error(`${manufacturer} is not a listed manufacturer in ${ROOT_NAME}'s ${K.manufacturers}. Do not pay it.`);
  const endpoint = await endpointOf(ctx, manufacturer);
  const fp = jobFingerprint(await ctx.ports.board.getJob(jobId)); // which job INSTANCE this number is on this board

  // Always a FRESH 402, verified against data read now. A quote from an earlier get_quotes is never reused.
  const quote = async (): Promise<Quoted> => {
    let fresh: Awaited<ReturnType<typeof freshQuote>>;
    try {
      fresh = await freshQuote(ctx, jobId, manufacturer);
    } catch (e) {
      if (e instanceof QuoteRefused) throw e;
      throw new Error(`${manufacturer}: could not get a verifiable quote for job ${jobId}: ${errMsg(e)}. Nothing was paid.`);
    }
    return quotedFrom(fresh);
  };
  const paid = await purchase(ctx, { who: manufacturer, url: `${endpoint}/print`, body: { jobId }, jobId, fp, kind: "print", quote });
  const body = paid.body as { status?: string; manifestHash?: string };
  return {
    jobId, manufacturer, amount: paid.amount, paymentRef: paid.paymentRef, transactionId: paid.transactionId,
    status: body.status ?? "unknown", printStatusLink: ctx.links ? ctx.links.job(jobId) : `${ctx.apiUrl.replace(/\/+$/, "")}/jobs/${jobId}`,
    ...paymentLinkOf(ctx, paid.paymentRef), manifestHash: body.manifestHash ?? null,
    resumed: paid.resumed,
    ...(paid.warning ? { warning: paid.warning } : {}),
  };
}

// ---- status

export async function jobStatus(ctx: KitCtx, jobId: number) {
  const job = await ctx.ports.board.getJob(jobId);
  const submissions = job.reveals.map((r) => {
    const s = job.scores.find((x) => x.designer.toLowerCase() === r.designer.toLowerCase());
    return { designer: r.designer, layoutHash: r.layoutHash, order: r.order, score: s ? { pass: s.pass, areaMm2: s.areaMm2, reportHash: s.reportHash } : null };
  });
  return { ...job, submissions };
}

export async function printStatus(ctx: KitCtx, jobId: number) {
  const job = await ctx.ports.board.getJob(jobId);
  const done = job.prints.find((p) => p.type === "PrintDone");
  return {
    jobId, state: job.state, printStarted: job.prints.some((p) => p.type === "PrintStarted"), printDone: done !== undefined, prints: job.prints,
    photoHash: done ? (done.ref as Hex) : null,
    photoLink: done ? (ctx.links ? ctx.links.file(done.ref) : `${ctx.apiUrl.replace(/\/+$/, "")}/files/${done.ref}`) : null,
  };
}

// The budget counts VALUE only (the bounty, a print, a verifier fee). Gas on a chain is paid on top and is not counted.
export const BUDGET_NOTE = "The budget counts value only (bounties, prints, verifier fees), not gas: on a chain every transaction also costs gas, which is paid from the same account and is not limited here.";

export function budgetStatus(ctx: KitCtx) {
  return { ...ctx.budget.status(), note: BUDGET_NOTE };
}

// ---- doctor

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

export async function doctor(ctx: KitCtx): Promise<{ ok: boolean; checks: Check[] }> {
  const checks: Check[] = [];
  const run = async (name: string, f: () => Promise<{ detail: string; fix?: string } | string>) => {
    try {
      const r = await f();
      checks.push({ name, ok: true, detail: typeof r === "string" ? r : r.detail });
    } catch (e) {
      const fix = (e as { fix?: string }).fix;
      checks.push({ name, ok: false, detail: errMsg(e), ...(fix ? { fix } : {}) });
    }
  };
  const fail = (message: string, fix: string): never => {
    throw Object.assign(new Error(message), { fix });
  };
  const get = async (url: string) => {
    const res = await fetchOf(ctx)(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  };
  const api = ctx.apiUrl.replace(/\/+$/, "");

  await run("api", async () => {
    try {
      await get(`${api}/health`);
    } catch (e) {
      return fail(`API at ${api} is not healthy: ${errMsg(e)}`, "Start the API (pnpm -F @fabswarm/api start) or set PCBX_API_URL.");
    }
    return `API at ${api} answers /health`;
  });
  await run("state", async () => {
    if (ctx.budget.fault) return fail(errMsg(ctx.budget.fault), "Inspect the state file; move it away only if starting from empty is acceptable.");
    return `state file readable; policy ${JSON.stringify(ctx.budget.policy)}`;
  });
  await run("payments", async () => {
    if (ctx.budget.fault) return fail("payments cannot be inspected: the state is unavailable (see the state check)", "Fix the state problem first.");
    const { unresolved: open, legacy } = ctx.budget.status();
    const legacyNote = legacy.length
      ? ` Legacy records (no job fingerprint, written by an older kit): ${legacy.join(", ")}; each blocks its job number until the human reviews it in state.json.`
      : "";
    if (open.length) {
      return fail(
        `payments needing attention: ${open.join(", ")} (reserved = maybe paid, pending-delivery = paid but not delivered, lost = paid and refused; see budget_status).${legacyNote}`,
        "Retry the pending ones with the same tool (the same payment is presented, nothing is paid twice); for reserved or lost ones ask the human to check the ledger and resolve them.",
      );
    }
    return `no unresolved payments.${legacyNote}`;
  });
  await run("registry", async () => {
    const names = await listedManufacturers(ctx).catch((e) => fail(errMsg(e), "Seed the registry (pnpm seed)."));
    const lib = await ctx.ports.registry.getText(ROOT_NAME, K.library);
    return `manufacturers: ${names.join(", ")}; footprint library: ${lib ?? "(not published)"}`;
  });
  await run("funds", async () => {
    // The funds check reads the local API's ledger. Only an explicitly configured chain ctx skips it. A LOCAL ctx whose
    // API has no ledger, or is in chain mode, is a misconfiguration and must fail (it would pay local value to a chain seller).
    if (networkOf(ctx) !== DEFAULT_NETWORK) return "funds: not checked (chain mode)";
    const res = await fetchOf(ctx)(`${api}/ledger/balances`);
    if (res.status === 409 && (await res.json().catch(() => ({}) as { code?: string })).code === "CHAIN_MODE") {
      return fail("the API is in chain mode but this ctx is local (it has no local ledger to read)", "Build the ctx with network/asset/ports from chainPortsFromEnv (chain mode), or point PCBX_API_URL at a local-mode API.");
    }
    if (res.status === 404) return fail(`the API at ${api} has no ledger (HTTP 404 on /ledger/balances)`, "Point PCBX_API_URL at a local-mode API, or build the ctx with network/asset/ports for chain mode.");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = (await res.json()) as { address: string; balance: number }[];
    const mine = rows.find((r) => r.address.toLowerCase() === lowerAddress(ctx))?.balance ?? 0;
    if (mine <= 0) return fail(`account ${lowerAddress(ctx)} has no funds`, "Ask the human to fund it (the API's dev faucet: POST /ledger/faucet).");
    return `account ${lowerAddress(ctx)} holds ${mine} tinybars`;
  });
  for (const name of await listedManufacturers(ctx).catch(() => [] as string[])) {
    await run(`manufacturer ${name}`, async () => {
      const missing: string[] = [];
      for (const key of [K.rules, K.ratecard, K.payee]) if (!(await ctx.ports.registry.getText(name, key))) missing.push(key);
      if (missing.length) return fail(`${name} is missing registry records: ${missing.join(", ")}`, "The manufacturer's operator must publish them.");
      const endpoint = await endpointOf(ctx, name).catch((e) => fail(errMsg(e), "The manufacturer's operator must publish its endpoint."));
      try {
        await get(`${endpoint}/health`);
      } catch (e) {
        return fail(`${name} at ${endpoint} is not reachable: ${errMsg(e)}`, "Ask the human to start that manufacturer agent.");
      }
      return `${name} answers at ${endpoint}`;
    });
  }
  await run("verifier", async () => {
    const name = VERIFIER_NAME;
    const price = await ctx.ports.registry.getText(name, "eth.fabswarm.verifier.price");
    const payee = await ctx.ports.registry.getText(name, K.payee);
    if (!price || !payee) return fail(`${name} is missing its price or payee record`, "The verifier's operator must publish eth.fabswarm.verifier.price and eth.fabswarm.hedera-account.");
    const endpoint = await endpointOf(ctx, name).catch((e) => fail(errMsg(e), "The verifier's operator must publish its endpoint."));
    try {
      await get(`${endpoint}/health`);
    } catch (e) {
      return fail(`${name} at ${endpoint} is not reachable: ${errMsg(e)}`, "Ask the human to start the verifier.");
    }
    return `${name} answers at ${endpoint}, fee ${price} tinybars`;
  });
  return { ok: checks.every((c) => c.ok), checks };
}

export const VERIFIER_NAME = "verifier.fabswarm.eth";
