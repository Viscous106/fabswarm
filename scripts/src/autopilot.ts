// `pnpm autopilot`: a scripted client agent for the demo, using the same kit functions an LLM agent would call.
//   post a job → wait for the designers and the verifier → finalize → ask both manufacturers for a quote, recompute
//   each, refuse what does not verify → pay the cheapest quote that does → wait for the print.
// It prints every step. Needs the stack from `pnpm demo` (or equivalent) and the keys from `pnpm keys` + `pnpm seed`.
// Env: PCBX_ENV_FILE (.env.local), PCBX_API_URL, PCBX_KIT_HOME (default: a fresh temp dir per run), PCBX_STEP_MINUTES (1: whole minutes, the length of each of the commit, reveal and score windows).
import { registryFromEnv } from "@pcbx/adapter-ens";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getQuotes, createCtx, payAndPrint, postJob, type KitCtx, type QuoteEntry } from "@pcbx/agent-kit";
import { Draft, type Hex } from "@pcbx/core";
import { parseActors, parseEnv } from "./keys.ts";

// The cheapest quote among those whose recomputation matched: a manufacturer that cannot prove its price is not a candidate.
export function chooseQuote(quotes: QuoteEntry[]): QuoteEntry | null {
  const ok = quotes.filter((q) => q.verdict?.ok === true && q.amount !== null);
  return ok.length === 0 ? null : ok.reduce((a, b) => (Number(b.amount) < Number(a.amount) ? b : a));
}

export function demoDraft(library: Hex): Draft {
  return Draft.parse({
    v: 1, title: "Sensor breakout with status LED", library,
    parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }],
    nets: [{ name: "VCC", pins: ["J1.1", "R1.1"] }, { name: "LED_A", pins: ["R1.2", "D1.1"] }, { name: "GND", pins: ["J1.4", "D1.2"] }],
    limits: { maxWidth: 6000, maxHeight: 4000 },
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const say = (m: string) => console.log(`[autopilot ${new Date().toISOString().slice(11, 19)}] ${m}`);
const hbar = (tinybars: number | string) => `${Number(tinybars) / 1e8} HBAR`;

async function run(ctx: KitCtx, stepMinutes: number): Promise<void> {
  const library = (await ctx.ports.registry.getText("pcbx.eth", "eth.pcbx.library")) as Hex | null;
  if (!library) throw new Error("the registry has no eth.pcbx.library record: is the API seeded?");
  const posted = await postJob(ctx, demoDraft(library), 300_000_000, { commitMin: stepMinutes, revealMin: stepMinutes, scoreMin: stepMinutes });
  say(`posted job ${posted.jobId} with a bounty of ${hbar(300_000_000)}; designers have ${stepMinutes} min to commit`);

  const job = () => ctx.ports.board.getJob(posted.jobId);
  const deadline = (await job()).scoreDl;
  while (Math.floor(Date.now() / 1000) <= deadline) await sleep(1000);

  const { winner } = await ctx.ports.board.finalize({ jobId: posted.jobId, caller: ctx.account.address.toLowerCase() as `0x${string}` });
  const j = await job();
  say(`finalized: ${j.scores.map((s) => `${s.designer.slice(0, 8)}… ${s.pass ? "pass" : "FAIL"} ${s.areaMm2} mm2`).join(" | ")}`);
  if (!winner) return say("no passing board: the bounty was kept for a refund (finalize returned no winner)");
  say(`winner ${winner}`);

  const quotes = await getQuotes(ctx, posted.jobId);
  for (const q of quotes) {
    if (!q.verdict) say(`${q.manufacturer}: no quote (${q.error})`);
    else if (q.verdict.ok) say(`${q.manufacturer}: quoted ${hbar(q.amount!)}, recomputed ${hbar(q.verdict.expected)} -> OK`);
    else say(`${q.manufacturer}: quoted ${hbar(q.amount!)}, recomputed ${hbar(q.verdict.expected)} -> REFUSED (${q.verdict.reasons.join(", ")})`);
  }
  const pick = chooseQuote(quotes);
  if (!pick) return say("no manufacturer's quote verified: nothing was paid");

  const bought = await payAndPrint(ctx, posted.jobId, pick.manufacturer);
  say(`paid ${hbar(bought.amount)} to ${pick.manufacturer} (${bought.paymentRef}); status ${bought.status}`);
  for (let i = 0; i < 120; i++) {
    if ((await job()).state === "Done") return say(`print done. Look at ${bought.printStatusLink}`);
    await sleep(1000);
  }
  say("the print has not finished after 2 minutes; it keeps running on the manufacturer");
}

if (import.meta.main) {
  const envFile = process.env.PCBX_ENV_FILE ?? ".env.local";
  const env = { ...parseEnv(readFileSync(envFile, "utf8")), ...(process.env as Record<string, string>) };
  const client = parseActors(env, env.PCBX_ROOT_NAME ?? "pcbx.eth").find((a) => a.id === "client")!;
  const registry = registryFromEnv(env) ?? undefined;
  const ctx = createCtx({ apiUrl: env.PCBX_API_URL ?? "http://localhost:8787", key: client.key, ...(registry ? { registry } : {}), home: env.PCBX_KIT_HOME ?? mkdtempSync(join(tmpdir(), "pcbx-autopilot-")) });
  // A fresh budget file per run unless PCBX_KIT_HOME says otherwise: the demo ledger is fake money, and a new demo database
  // restarts job ids at 1, which an old budget file would mistake for jobs that were already paid.
  run(ctx, Number(env.PCBX_STEP_MINUTES ?? 1)).catch((e: Error) => {
    console.error(`autopilot stopped: ${e.message}`);
    process.exit(1);
  });
}
