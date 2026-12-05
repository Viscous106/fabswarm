// `pnpm autopilot`: a scripted client agent for the demo, using the same kit functions an LLM agent would call.
//   post a job → wait for the designers and the verifier → finalize → ask both manufacturers for a quote, recompute
//   each, refuse what does not verify → pay the cheapest quote that does → wait for the print.
// It prints every step. Needs the stack from `pnpm demo` (or equivalent) and the keys from `pnpm keys` + `pnpm seed`.
// Env: PCBX_ENV_FILE (.env.local), PCBX_API_URL, PCBX_KIT_HOME (default: a fresh temp dir per run), PCBX_STEP_MINUTES (1: whole minutes, the length of each of the commit, reveal and score windows).
// Ratings: with PCBX_RATINGS_ADDRESS in chain mode (or a Tachi deployment that has a Ratings contract) the client reads each
// manufacturer's ON-CHAIN rating, chooses among VERIFIED quotes by the price weighed by it (core effectivePrice), and after the
// print rates the manufacturer (5 if PrintDone arrived in time, else 2) and the winning designer (5). Without it: as before.
// PCBX_EXPLORER_TX_URL ({tx} or {rawtx}) links the rating transactions; default HashScan on Hedera testnet, tachibtcscan on Tachi.
import { registryFromEnv } from "@fabswarm/adapter-ens";
// Chain mode: with PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS set (as `make demo-chain` does, and PCBX_CHAIN_UNITS) the client's
// board and payments are the chain's, signed with the client key; files and the registry stay on the API.
// Tachi: PCBX_CHAIN=tachi (in the shell) runs the same cycle on Tachi signet with the client's Tachi key (PCBX_TACHI_KEY_CLIENT):
// the bounty is tFAB escrowed by JobBoardToken, the print is x402 from the client's AgentWallet, and a manufacturer the wallet's
// owner did not allow-list (the SIMULATED one) is skipped, because the wallet would refuse to pay it.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chainModeFromEnv, chainPortsFromEnv, type EvmEscrow } from "@fabswarm/adapter-evm";
import { agentWalletAbi, explorerTx, tachiModeFromEnv, tachiPortsFromEnv, tachiTransport, type TachiPorts } from "@fabswarm/adapter-tachi/agent";
import { createPublicClient } from "viem";
import { HttpFiles, HttpRegistry, withApiToken } from "@fabswarm/core";
import { getQuotes, createCtx, lowerAddress, payAndPrint, postJob, rateJob, X402_ASSET, X402_NETWORK, x402PaymentsFromEnv, type KitCtx, type QuoteEntry } from "@fabswarm/agent-kit";
import { Draft, type Address, type Hex, type JobBoardPort } from "@fabswarm/core";
import { refuseChainVarsInKeysFile } from "./chain-env.ts";
import { parseActors, parseEnv } from "./keys.ts";

// Among the quotes whose recomputation matched, the lowest EFFECTIVE price: the quote weighed by the manufacturer's on-chain
// rating (the kit's effectiveAmount; without ratings it equals the quote, so this is the plain cheapest). A manufacturer that
// cannot prove its price is never a candidate, whatever its rating. Ties keep the first listed.
const effective = (q: QuoteEntry): number => q.effectiveAmount ?? Number(q.amount);
const verified = (quotes: QuoteEntry[]) => quotes.filter((q) => q.verdict?.ok === true && q.amount !== null);
export function chooseQuote(quotes: QuoteEntry[]): QuoteEntry | null {
  const ok = verified(quotes);
  return ok.length === 0 ? null : ok.reduce((a, b) => (effective(b) < effective(a) ? b : a));
}

// The rating part of a quote's line: "rating 4.75 (2 jobs), effective 0.91 HBAR"; "" when the client reads no ratings.
export function ratingNote(q: QuoteEntry, fmt: (n: number) => string): string {
  if (q.ratingError) return ` | rating not read (${q.ratingError}), counted as neutral`;
  if (!q.rating) return "";
  const r = q.rating.average === null ? "unrated (neutral 3)" : `rating ${q.rating.average} (${q.rating.count} job${q.rating.count === 1 ? "" : "s"})`;
  return ` | ${r}${q.effectiveAmount == null ? "" : `, effective ${fmt(Math.round(q.effectiveAmount))}`}`;
}

// Why `pick` won, in one line.
export function whyChosen(quotes: QuoteEntry[], pick: QuoteEntry, fmt: (n: number) => string): string {
  const others = verified(quotes).filter((q) => q !== pick);
  const refused = quotes.filter((q) => q.verdict && !q.verdict.ok).map((q) => q.manufacturer);
  const tail = refused.length ? `; refused, whatever their rating: ${refused.join(", ")}` : "";
  if (others.length === 0) return `${pick.manufacturer} is the only verified quote${tail}`;
  const rated = quotes.some((q) => q.rating != null);
  const cheapest = others.reduce((a, b) => (Number(b.amount) < Number(a.amount) ? b : a));
  const rest = others.map((q) => `${q.manufacturer} ${fmt(Math.round(effective(q)))}`).join(", ");
  if (!rated) return `${pick.manufacturer} is the cheapest verified quote (${fmt(Number(pick.amount))}; next: ${others.map((q) => `${q.manufacturer} ${fmt(Number(q.amount))}`).join(", ")})${tail}`;
  if (Number(pick.amount) > Number(cheapest.amount)) {
    return `${pick.manufacturer} won on its rating: it quoted more than ${cheapest.manufacturer} (${fmt(Number(pick.amount))} vs ${fmt(Number(cheapest.amount))}), but its effective price ${fmt(Math.round(effective(pick)))} is the lowest (${rest})${tail}`;
  }
  return `${pick.manufacturer} has the lowest effective price ${fmt(Math.round(effective(pick)))} (${rest})${tail}`;
}

// An explorer link for a transaction hash: PCBX_EXPLORER_TX_URL ({tx} or {rawtx}), else tachibtcscan on Tachi, HashScan on
// Hedera testnet (chain 296), else the bare hash.
export function txLink(hash: string, o: { template?: string; tachi?: boolean; network?: string }): string {
  const t = o.template?.trim();
  if (t) return t.replaceAll("{rawtx}", hash.replace(/^0x/, "")).replaceAll("{tx}", hash);
  if (o.tachi) return explorerTx(hash);
  if (o.network === "chain:296" || o.network === "hedera:testnet") return `https://hashscan.io/testnet/transaction/${hash}`;
  return hash;
}

export function demoDraft(library: Hex): Draft {
  return Draft.parse({
    v: 1, title: "Sensor breakout with status LED", library,
    parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }],
    nets: [{ name: "VCC", pins: ["J1.1", "R1.1"] }, { name: "LED_A", pins: ["R1.2", "D1.1"] }, { name: "GND", pins: ["J1.4", "D1.2"] }],
    limits: { maxWidth: 6000, maxHeight: 4000 },
  });
}

// The client's kit context: the API's ports in phase 1, the chain's board and payments in chain mode (one chain variable
// without the other is refused by chainModeFromEnv). With PCBX_ESCROW_ADDRESS the print is locked in PrintEscrow and the ctx
// carries `escrow` (the client releases it after PrintDone). `o.fetch` / `o.now` are for tests (an in-process market).
export type ClientCtx = Omit<KitCtx, "escrow"> & { escrow?: EvmEscrow };
export async function clientCtx(env: Record<string, string | undefined>, key: `0x${string}`, home: string, tachi?: TachiPorts, o: { fetch?: typeof fetch; now?: () => number } = {}): Promise<ClientCtx> {
  const apiUrl = env.PCBX_API_URL ?? "http://localhost:8787";
  const f = o.fetch ?? fetch;
  const inject = { ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.now ? { now: o.now } : {}) };
  const registry = registryFromEnv(env) ?? undefined; // PCBX_REGISTRY=ens: the client checks quotes against the rate card on ENS
  const reg = registry ? { registry } : {};
  if (tachi) {
    return createCtx({
      apiUrl, key, home, ...reg, ...inject, ...(tachi?.ratings ? { ratings: tachi.ratings } : {}), network: tachi.network, asset: tachi.asset,
      ports: { board: tachi.board, payments: tachi.payments, files: new HttpFiles(apiUrl, withApiToken(f, apiUrl, process.env.PCBX_API_TOKEN)), registry: new HttpRegistry(apiUrl, f) },
    }) as ClientCtx; // no escrow on Tachi (prints are x402 from the AgentWallet)
  }
  if (!chainModeFromEnv(env)) {
    if (env.PCBX_PAYMENTS?.trim()) throw new Error("PCBX_PAYMENTS=x402 needs chain mode (PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS)");
    return createCtx({ apiUrl, key, home, ...reg, ...inject }) as ClientCtx;
  }
  const chain = await chainPortsFromEnv(env, { key });
  // PCBX_PAYMENTS=x402: the print is a signed Hedera transfer the manufacturer settles through the facilitator; the bounty is
  // still the JobBoard's. The client's own account is looked up from its key (a complete ECDSA account is required).
  const x402 = await x402PaymentsFromEnv(env, key);
  // the escrow only holds prints paid through it: an x402 print never touches it
  const escrow = chain.escrow && !x402 ? chain.escrow : undefined;
  const ctx = createCtx({
    apiUrl, key, home, ...reg, ...inject, ...(chain.ratings ? { ratings: chain.ratings } : {}), ...(escrow ? { escrow } : {}), network: x402 ? X402_NETWORK : chain.network, asset: x402 ? X402_ASSET : chain.asset,
    ports: { board: chain.board, payments: x402 ?? chain.payments, files: new HttpFiles(apiUrl, withApiToken(f, apiUrl, process.env.PCBX_API_TOKEN)), registry: new HttpRegistry(apiUrl, f) },
  });
  return ctx as ClientCtx; // ctx.escrow is this EvmEscrow (the kit's EscrowPort, typed here as the full adapter)
}

// finalize right at the score deadline: on a chain the contract compares the BLOCK's timestamp with the deadline, and a host
// clock that runs ahead of consensus makes the first try revert TOO_EARLY although the bounty was long since paid. Only that code
// is retried (a few times, about a block apart); any other error is real and thrown at once.
export async function finalizeWithRetry(
  board: Pick<JobBoardPort, "finalize">,
  p: { jobId: number; caller: Address },
  o: { retries?: number; delayMs?: number; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void } = {},
): ReturnType<JobBoardPort["finalize"]> {
  const retries = o.retries ?? 8;
  const delayMs = o.delayMs ?? 2500;
  const wait = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await board.finalize(p);
    } catch (e) {
      if ((e as { code?: unknown }).code !== "TOO_EARLY" || attempt >= retries) throw e;
      o.log?.(`finalize said TOO_EARLY (this host's clock is ahead of the chain's): trying again in ${delayMs / 1000} s (${attempt + 1}/${retries})`);
      await wait(delayMs);
    }
  }
}

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sayConsole = (m: string) => console.log(`[autopilot ${new Date().toISOString().slice(11, 19)}] ${m}`);
const say = sayConsole;
let unit = "HBAR"; // tFAB on Tachi: the same 8 decimals
const hbar = (tinybars: number | string) => `${Number(tinybars) / 1e8} ${unit}`;

// May the client's AgentWallet pay this address? Read from the wallet contract on Tachi (its owner's allow-list), never assumed.
function walletAllows(tachi: TachiPorts): (payTo: string) => Promise<boolean> {
  const wallet = Object.values(tachi.deployment.wallets).find((w) => w?.agent.toLowerCase() === tachi.address)?.address;
  if (!wallet) throw new Error(`the client ${tachi.address} has no AgentWallet in the Tachi deployment`);
  const pub = createPublicClient({ transport: tachiTransport({ rpc: tachi.rpc }) });
  return async (payTo) => (await pub.readContract({ address: wallet as Address, abi: agentWalletAbi, functionName: "allowedPayee", args: [payTo as Address] })) as boolean;
}

// After PrintDone the client releases the escrowed print to the manufacturer (money moves only now). Returns the release tx, or
// null with the reason logged when there is nothing to release (no lock for that payment, or not marked delivered yet).
// `wait`: the manufacturer marks the lock delivered in its OWN transaction right after PrintDone, so a client that sees Done can
// read the lock before that lands (seen live on Hedera, 6 Dec: lock 1 was still Locked 1 s after Done). A Locked lock is re-read
// up to `tries` times, `delayMs` apart; any other state is final at once. Default: one read.
export async function releaseAfterPrint(
  escrow: EvmEscrow, paymentRef: string, client: Address, log: (line: string) => void, link: (hash: string) => string = (h) => h,
  wait: { tries?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<string | null> {
  const lock = await escrow.lockOf(paymentRef);
  if (!lock) return (log(`escrow: no lock for the print payment ${paymentRef}: nothing to release`), null);
  const tries = Math.max(1, wait.tries ?? 1);
  let now = await escrow.getLock(lock.lockId);
  for (let i = 1; i < tries && now.state === "Locked"; i++) {
    if (i === 1) log(`escrow: lock ${lock.lockId} not marked delivered yet; waiting for the manufacturer's markDelivered`);
    await (wait.sleep ?? sleepReal)(wait.delayMs ?? 2000);
    now = await escrow.getLock(lock.lockId);
  }
  if (now.state !== "Delivered") return (log(`escrow: lock ${lock.lockId} is ${now.state}, not Delivered: not released`), null);
  const tx = await escrow.release(lock.lockId, client);
  log(`escrow: released lock ${lock.lockId} (${hbar(Number(lock.amount))}) to ${lock.payee}: ${link(tx)}`);
  return tx;
}

// One market cycle as the client. `now` (unix s), `sleep` and `log` are injectable so a test can run it on an anvil whose time
// it drives; the defaults are the wall clock, a real sleep and the console.
export interface CycleOptions {
  stepMinutes: number;
  allowed?: (payTo: string) => Promise<boolean>;
  link?: (hash: string) => string;
  escrow?: EvmEscrow;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}
export interface CycleResult {
  jobId: number;
  winner: Address | null;
  pick: string | null;
  paymentRef: string | null;
  done: boolean;
  releaseTx: string | null;
  ratingTxs: string[];
}

export async function runCycle(ctx: KitCtx, o: CycleOptions): Promise<CycleResult> {
  const say = o.log ?? sayConsole;
  const sleep = o.sleep ?? sleepReal;
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const link = o.link ?? ((h: string) => h);
  const { stepMinutes, allowed } = o;
  if (ctx.ratings) say("ratings: on chain; quotes are compared by the price weighed by each manufacturer's rating");
  if (o.escrow) say("escrow: the print is locked in PrintEscrow and released to the manufacturer only after PrintDone");
  const library = (await ctx.ports.registry.getText("fabswarm.eth", "eth.fabswarm.library")) as Hex | null;
  if (!library) throw new Error("the registry has no eth.fabswarm.library record: is the API seeded?");
  const posted = await postJob(ctx, demoDraft(library), 300_000_000, { commitMin: stepMinutes, revealMin: stepMinutes, scoreMin: stepMinutes });
  const result: CycleResult = { jobId: posted.jobId, winner: null, pick: null, paymentRef: null, done: false, releaseTx: null, ratingTxs: [] };
  say(`posted job ${posted.jobId} with a bounty of ${hbar(300_000_000)}; designers have ${stepMinutes} min to commit`);

  const job = () => ctx.ports.board.getJob(posted.jobId);
  const deadline = (await job()).scoreDl;
  while (now() <= deadline) await sleep(1000);

  const { winner } = await finalizeWithRetry(ctx.ports.board, { jobId: posted.jobId, caller: ctx.account.address.toLowerCase() as `0x${string}` }, { log: say });
  const j = await job();
  say(`finalized: ${j.scores.map((s) => `${s.designer.slice(0, 8)}… ${s.pass ? "pass" : "FAIL"} ${s.areaMm2} mm2`).join(" | ")}`);
  if (!winner) return (say("no passing board: the bounty was kept for a refund (finalize returned no winner)"), result);
  result.winner = winner;
  say(`winner ${winner}`);

  const quotes = await getQuotes(ctx, posted.jobId);
  for (const q of quotes) {
    if (!q.verdict) say(`${q.manufacturer}: no quote (${q.error})`);
    else if (q.verdict.ok) say(`${q.manufacturer}: quoted ${hbar(q.amount!)}, recomputed ${hbar(q.verdict.expected)} -> OK${ratingNote(q, hbar)}`);
    else say(`${q.manufacturer}: quoted ${hbar(q.amount!)}, recomputed ${hbar(q.verdict.expected)} -> REFUSED (${q.verdict.reasons.join(", ")})${ratingNote(q, hbar)}`);
  }
  const payable: QuoteEntry[] = [];
  for (const q of quotes) {
    if (allowed && q.verdict?.ok && q.req && !(await allowed(q.req.payTo))) {
      say(`${q.manufacturer}: skipped, its payee ${q.req.payTo} is not on the AgentWallet's allow-list (the owner's spending policy: the wallet would refuse it on chain)`);
    } else payable.push(q);
  }
  const pick = chooseQuote(payable);
  if (!pick) return (say("no manufacturer's quote verified: nothing was paid"), result);
  result.pick = pick.manufacturer;
  if (ctx.ratings) say(`chose ${pick.manufacturer}: ${whyChosen(payable, pick, hbar)}`);

  const bought = await payAndPrint(ctx, posted.jobId, pick.manufacturer);
  result.paymentRef = bought.paymentRef;
  say(`${o.escrow ? "locked" : "paid"} ${hbar(bought.amount)} ${o.escrow ? "in escrow for" : "to"} ${pick.manufacturer} (${bought.paymentRef}); status ${bought.status}`);
  let done = false;
  for (let i = 0; i < 120 && !done; i++) {
    done = (await job()).state === "Done";
    if (!done) await sleep(1000);
  }
  result.done = done;
  say(done ? `print done. Look at ${bought.printStatusLink}` : "the print has not finished after 2 minutes; it keeps running on the manufacturer");
  if (o.escrow && done) {
    try {
      result.releaseTx = await releaseAfterPrint(o.escrow, bought.paymentRef, lowerAddress(ctx), say, link, { tries: 30, delayMs: 2000, sleep });
    } catch (e) {
      say(`escrow: release refused: ${(e as Error).message}`);
    }
  }
  if (!ctx.ratings) return result;

  // The client's on-chain ratings: what the next client's choice reads.
  const manufacturerScore = done ? 5 : 2;
  try {
    const r = await rateJob(ctx, { jobId: posted.jobId, manufacturer: pick.manufacturer, manufacturerScore, designerScore: 5 });
    for (const x of [r.manufacturer, r.designer]) {
      const who = x.role === "manufacturer" ? pick.manufacturer : `designer ${x.subject}`;
      if (x.tx) result.ratingTxs.push(x.tx);
      say(x.tx ? `rated ${who} ${x.score}/5 on chain: ${link(x.tx)}` : `rating ${who} refused: ${x.refused} (${x.message})`);
    }
  } catch (e) {
    say(`rating refused: ${(e as Error).message}`);
  }
  return result;
}

if (import.meta.main) {
  const envFile = process.env.PCBX_ENV_FILE ?? ".env.local";
  const text = readFileSync(envFile, "utf8");
  try {
    refuseChainVarsInKeysFile(envFile, text); // from the file they would send this client's money to a chain unasked (`make autopilot-chain` sets them in the shell)
  } catch (e) {
    console.error(`autopilot stopped: ${(e as Error).message}`);
    process.exit(1);
  }
  const env = { ...parseEnv(text), ...(process.env as Record<string, string>) };
  let tachi: TachiPorts | undefined;
  let key: `0x${string}`;
  try {
    if (tachiModeFromEnv(env)) {
      key = (env.PCBX_TACHI_KEY_CLIENT?.trim() || "") as `0x${string}`;
      if (!key) throw new Error("PCBX_CHAIN=tachi needs PCBX_TACHI_KEY_CLIENT (run `tachi keys`)");
      tachi = tachiPortsFromEnv(env, { key });
      unit = "tFAB";
      say(`Tachi signet: board ${tachi.deployment.board}, client ${tachi.address}`);
    } else key = parseActors(env, env.PCBX_ROOT_NAME ?? "fabswarm.eth").find((a) => a.id === "client")!.key;
  } catch (e) {
    console.error(`autopilot stopped: ${(e as Error).message}`);
    process.exit(1);
  }
  // A fresh budget file per run unless PCBX_KIT_HOME says otherwise: the demo ledger is fake money, and a new demo database
  // restarts job ids at 1, which an old budget file would mistake for jobs that were already paid.
  clientCtx(env, key, env.PCBX_KIT_HOME ?? mkdtempSync(join(tmpdir(), "fabswarm-autopilot-")), tachi).then((ctx) => {
    const link = (hash: string) => txLink(hash, { template: env.PCBX_EXPLORER_TX_URL, tachi: Boolean(tachi), network: env.PCBX_CHAIN_ID?.trim() ? `chain:${env.PCBX_CHAIN_ID.trim()}` : ctx.network });
    return runCycle(ctx, { stepMinutes: Number(env.PCBX_STEP_MINUTES ?? 1), ...(tachi ? { allowed: walletAllows(tachi) } : {}), link, ...(ctx.escrow ? { escrow: ctx.escrow } : {}) });
  }).catch((e: Error) => {
    console.error(`autopilot stopped: ${e.message}`);
    process.exit(1);
  });
}
