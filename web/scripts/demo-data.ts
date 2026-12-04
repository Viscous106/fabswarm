// Fills a running API (services/api, phase 1) with one full cycle of demo data, so every page of the website
// has something real to show: a finished job with a refused quote and a paid one, a refunded job, and an open one.
//
//   cd services/api && PORT=8787 PCBX_DB=$TMPDIR/demo.sqlite PCBX_DEV_FAUCET=1 PCBX_OPERATOR_TOKEN=demo-token \
//     PCBX_VERIFIER_ADDRESS=0x00000000000000000000000000000000000000fe node src/main.ts
//   PCBX_OPERATOR_TOKEN=demo-token node web/scripts/demo-data.ts        # about 15 s: the deadlines are real time
//
// Environment (all optional except the token for names):
//   PCBX_API_URL            default http://localhost:8787
//   PCBX_OPERATOR_TOKEN     the API's token for registry writes. Without it the names cannot be given addresses,
//                           so the website shows raw addresses marked "unlisted"
//   PCBX_VERIFIER_ADDRESS   default 0x00..00fe: must equal the one the API was started with (it alone may post scores)
//   PCBX_ROOT_NAME          default fabswarm.eth
//   PCBX_DEMO_STEP          seconds between the commit, reveal and score deadlines, default 3
// Flags: --skip-refund-job, --skip-open-job
//
// What it does, in order (HLD section 6 and 16):
//   1. gives each registry name its address (the `addr` record) and the mill and sim their payTo record;
//   2. funds the client and the designers from the dev faucet (only the shortfall, so reruns do not pile up);
//   3. uploads a draft, the job rules (mergeRules of the manufacturers' rules), the layouts, reports and a photo;
//   4. posts job 1 with deadlines of +1, +2, +3 steps: three designers commit, reveal, pay the verifier fee (3),
//      get scored by the verifier; the smallest passing board wins the bounty after the score deadline (4);
//   5. the client agent asks both manufacturers for a quote, recomputes each from the registry's rate card and the
//      winner's report, signs and posts its verdicts: the sim quotes its own card x 1.4 and is refused, the mill
//      matches and is paid (2); the mill marks the print started and done;
//   6. job 2 (unless skipped): one designer's layout fails, so the bounty is refunded;
//   7. job 3 (unless skipped): left open, in its commit window.
//
// HONESTY: the layout files, the reports and the photo are synthetic placeholders made here, not output of the KiCad
// pipeline. The reports are valid against core's Report schema and are what the website recomputes prices from.
// Everything else (ledger moves, commit-reveal, scores, signatures, quote verdicts) goes through the real API.
import { randomBytes } from "node:crypto";
import {
  canonicalBytes, commitment, Draft, hashBytes, hashJson, mergeRules, orderOf, price, quoteLogDigest, RateCard, Report, Rules,
  type Address, type Features, type Hex, type QuoteLogEntry,
} from "@fabswarm/core";
import { keccak256, stringToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const API = (process.env.PCBX_API_URL ?? "http://localhost:8787").replace(/\/+$/, "");
const TOKEN = process.env.PCBX_OPERATOR_TOKEN ?? "";
const VERIFIER = (process.env.PCBX_VERIFIER_ADDRESS ?? "0x00000000000000000000000000000000000000fe").toLowerCase() as Address;
const ROOT = process.env.PCBX_ROOT_NAME ?? "fabswarm.eth";
const STEP = Number(process.env.PCBX_DEMO_STEP ?? 3);
const IMAGE = "fabswarm-pipeline:dev";
const SKIP_REFUND = process.argv.includes("--skip-refund-job");
const SKIP_OPEN = process.argv.includes("--skip-open-job");

const NAMES = {
  mill: `mill.${ROOT}`, sim: `sim.${ROOT}`, verifier: `verifier.${ROOT}`, d1: `d1.${ROOT}`, d2: `d2.${ROOT}`, d3: `d3.${ROOT}`,
};
const addr = (suffix: string): Address => `0x${suffix.padStart(40, "0")}` as Address;
const ADDRESS: Record<string, Address> = {
  [NAMES.mill]: addr("a1"), [NAMES.sim]: addr("a2"), [NAMES.verifier]: VERIFIER, [NAMES.d1]: addr("d1"), [NAMES.d2]: addr("d2"), [NAMES.d3]: addr("d3"),
};
// A public, throwaway key for the demo client: it only has to sign quote logs. Never use it for anything else.
const CLIENT = privateKeyToAccount(keccak256(stringToBytes("fabswarm-demo-client")));
const clientAddress = CLIENT.address.toLowerCase() as Address;

const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const hbar = (tinybars: number) => `${tinybars / 1e8} HBAR`;
const log = (msg: string) => console.log(msg);

async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

async function text(name: string, key: string): Promise<string | null> {
  const res = await fetch(`${API}/registry/${encodeURIComponent(name)}/text/${encodeURIComponent(key)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`registry read ${name} ${key} answered ${res.status}`);
  return ((await res.json()) as { value: string }).value;
}

async function upload(bytes: Uint8Array): Promise<Hex> {
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const res = await fetch(`${API}/files`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body });
  if (!res.ok) throw new Error(`POST /files answered ${res.status}: ${await res.text()}`);
  const { hash } = (await res.json()) as { hash: Hex };
  if (hash !== hashBytes(bytes)) throw new Error("the API's file hash is not keccak256 of the bytes");
  return hash;
}

async function sleepUntil(unixSeconds: number) {
  const ms = unixSeconds * 1000 - Date.now() + 400;
  if (ms > 0) await sleep(ms);
}

// ---------------------------------------------------------------- 1. names

async function nameRecords() {
  if (TOKEN === "") {
    log("PCBX_OPERATOR_TOKEN is not set: names get no addresses, so the website will show raw addresses as unlisted.");
    return;
  }
  const put = async (name: string, key: string, value: string) => {
    if ((await text(name, key)) === value) return;
    await call("PUT", `/registry/${encodeURIComponent(name)}/text/${encodeURIComponent(key)}`, { value }, { authorization: `Bearer ${TOKEN}` });
  };
  for (const [name, address] of Object.entries(ADDRESS)) await put(name, "addr", address);
  await put(NAMES.mill, "eth.fabswarm.hedera-account", ADDRESS[NAMES.mill]!); // payTo, in phase 1 the agent's address
  await put(NAMES.sim, "eth.fabswarm.hedera-account", ADDRESS[NAMES.sim]!);
  log(`registry: gave ${Object.keys(ADDRESS).length} names their addresses`);
}

// ---------------------------------------------------------------- 2. money

async function fund() {
  const balances = await call<{ address: string; balance: number }[]>("GET", "/ledger/balances");
  const have = (a: string) => balances.find((b) => b.address === a.toLowerCase())?.balance ?? 0;
  const topUp = async (address: Address, target: number, who: string) => {
    const short = target - have(address);
    if (short > 0) {
      await call("POST", "/ledger/faucet", { address, amount: short });
      log(`faucet: ${who} +${hbar(short)}`);
    }
  };
  await topUp(clientAddress, 2_000_000_000, "client"); // 20 HBAR
  for (const n of [NAMES.d1, NAMES.d2, NAMES.d3]) await topUp(ADDRESS[n]!, 200_000_000, n); // 2 HBAR each
}

// ---------------------------------------------------------------- 3. the job's files

const FEATURES: Record<string, Features> = {
  [NAMES.d1]: { areaMm2: 1560, width: 5200, height: 3000, holes: 14, layers: 1 }, // naive grid: big
  [NAMES.d2]: { areaMm2: 1104, width: 4600, height: 2400, holes: 14, layers: 1 }, // greedy pack
  [NAMES.d3]: { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 }, // LLM-guided: smallest (HLD 9.4)
};

const DRAFT = Draft.parse({
  v: 1,
  title: "Sensor breakout with status LED",
  library: `0x${"00".repeat(32)}`, // placeholder: the pinned library hash exists once the pipeline image is built
  parts: [
    { ref: "J1", fp: "PinHeader_1x08_P2.54" },
    { ref: "J2", fp: "PinHeader_1x06_P2.54" },
    { ref: "R1", fp: "R_1206" },
    { ref: "D1", fp: "LED_1206" },
  ],
  nets: [
    { name: "VCC", pins: ["J1.1", "J2.1", "R1.1"] },
    { name: "LED_A", pins: ["R1.2", "D1.1"] },
    { name: "GND", pins: ["J1.8", "J2.6", "D1.2"] },
  ],
  limits: { maxWidth: 6000, maxHeight: 4000 },
});

async function sharedFiles(): Promise<{ draftHash: Hex; rulesHash: Hex; photoHash: Hex; rules: Rules }> {
  const rulesOf = async (name: string) => {
    const raw = await text(name, "eth.fabswarm.pcb.rules");
    if (raw === null) throw new Error(`${name} has no eth.fabswarm.pcb.rules record: is the registry seeded?`);
    return Rules.parse(JSON.parse(raw));
  };
  const rules = mergeRules([await rulesOf(NAMES.mill), await rulesOf(NAMES.sim)], DRAFT.limits);
  const draftHash = await upload(canonicalBytes(DRAFT));
  const rulesHash = await upload(canonicalBytes(rules));
  const photoHash = await upload(stringToBytes("demo placeholder: the webcam photo of the finished board would be here"));
  return { draftHash, rulesHash, photoHash, rules };
}

// A layout and its report for one designer. Both are synthetic placeholders (see HONESTY above).
async function layoutAndReport(jobId: number, name: string, draftHash: Hex, rulesHash: Hex, pass: boolean) {
  const layoutHash = await upload(stringToBytes(`(kicad_pcb (demo placeholder for ${name}, job ${jobId}))`));
  const features = FEATURES[name]!;
  const report = Report.parse({
    v: 1, jobId, designer: ADDRESS[name], layoutHash, draftHash, rulesHash, image: IMAGE,
    checks: { parts: true, geometry: true, nets: true, drcErrors: pass ? 0 : 3, unconnected: 0, outline: true, layers: true },
    features, pass,
  });
  const reportHash = await upload(canonicalBytes(report));
  return { layoutHash, reportHash, features };
}

// ---------------------------------------------------------------- the board

async function postJob(f: { draftHash: Hex; rulesHash: Hex }, bounty: number, step: number) {
  const t = now();
  const dl = { commitDl: t + step, revealDl: t + 2 * step, scoreDl: t + 3 * step };
  const { jobId } = await call<{ jobId: number }>("POST", "/jobs", {
    client: clientAddress, draftHash: f.draftHash, rulesHash: f.rulesHash, bounty, ...dl,
  });
  log(`job ${jobId}: posted with ${hbar(bounty)} (commit ${step}s, reveal ${2 * step}s, score ${3 * step}s from now)`);
  return { jobId, ...dl };
}

interface Entry {
  name: string;
  layoutHash: Hex;
  reportHash: Hex;
  features: Features;
  salt: Hex;
  pass: boolean;
}

async function commitAll(jobId: number, entries: Entry[]) {
  for (const e of entries) {
    await call("POST", `/jobs/${jobId}/commit`, { designer: ADDRESS[e.name], commitment: commitment(jobId, ADDRESS[e.name]!, e.layoutHash, e.salt) });
  }
  log(`job ${jobId}: ${entries.length} designer(s) committed`);
}

async function revealAndScore(jobId: number, entries: Entry[], verifierFee: number) {
  for (const e of entries) {
    await call("POST", `/jobs/${jobId}/reveal`, { designer: ADDRESS[e.name], layoutHash: e.layoutHash, salt: e.salt });
    // (3): the designer pays the verifier for the official check, then the verifier posts the score
    await call("POST", "/ledger/transfer", {
      from: ADDRESS[e.name], to: VERIFIER, amount: verifierFee, reason: "402-payment", memo: { jobId, designer: ADDRESS[e.name] },
    });
    await call("POST", `/jobs/${jobId}/score`, {
      designer: ADDRESS[e.name], pass: e.pass, areaMm2: e.features.areaMm2, reportHash: e.reportHash, verifier: VERIFIER,
    });
  }
  log(`job ${jobId}: ${entries.length} layout(s) revealed, paid for and scored`);
}

// ---------------------------------------------------------------- the quote check (client agent)

async function quoteCheck(jobId: number, winnerFeatures: Features, jobRules: Rules) {
  const quotes: { name: string; quoted: number; expected: number; ok: boolean; reasons: string[] }[] = [];
  // The SIMULATED manufacturer charges its own card x 1.4 (HLD 6.6); the mill charges its card. Integer arithmetic only.
  const FACTOR: Record<string, [number, number]> = { [NAMES.sim]: [14, 10], [NAMES.mill]: [1, 1] };
  for (const name of [NAMES.sim, NAMES.mill]) {
    const raw = await text(name, "eth.fabswarm.pcb.ratecard");
    if (raw === null) throw new Error(`${name} has no rate card`);
    // the client agent's recomputation: the card applied to the board, for the draft's order, under the job's rules
    const expected = price(RateCard.parse(JSON.parse(raw)), winnerFeatures, { order: orderOf(DRAFT), rules: jobRules }).total;
    const [num, den] = FACTOR[name]!;
    const quoted = Math.ceil((expected * num) / den); // what the manufacturer asks
    quotes.push({ name, quoted, expected, ok: quoted === expected, reasons: quoted === expected ? [] : ["AMOUNT"] });
  }
  for (const q of quotes) {
    const entry: QuoteLogEntry = {
      jobId, manufacturer: q.name, ok: q.ok, amount: String(q.quoted), expected: q.expected, reasons: q.reasons,
      signer: clientAddress, ts: now(),
    };
    const signature = await CLIENT.signMessage({ message: { raw: quoteLogDigest(entry) } });
    await call("POST", "/logs/quote", { ...entry, signature });
    log(`job ${jobId}: ${q.name} quoted ${hbar(q.quoted)}, its card says ${hbar(q.expected)}: ${q.ok ? "accepted" : `REFUSED (${q.reasons.join(", ")})`}`);
    await sleep(1100); // a second apart, so the two verdicts have different timestamps
  }
  return quotes;
}

async function payAndPrint(jobId: number, photoHash: Hex, mill: { quoted: number }) {
  const requirement = {
    scheme: "exact", network: "local", asset: "HBAR", amount: String(mill.quoted), payTo: ADDRESS[NAMES.mill],
    maxTimeoutSeconds: 60, extra: { jobId },
  };
  const { txId } = await call<{ txId: string }>("POST", "/ledger/transfer", {
    from: clientAddress, to: ADDRESS[NAMES.mill], amount: mill.quoted, reason: "402-payment", memo: { jobId, quoteHash: hashJson(requirement) },
  });
  log(`job ${jobId}: client paid ${NAMES.mill} ${hbar(mill.quoted)} (${txId})`);
  await call("POST", `/jobs/${jobId}/printing`, { manufacturer: ADDRESS[NAMES.mill], paymentRef: txId });
  await call("POST", `/jobs/${jobId}/done`, { manufacturer: ADDRESS[NAMES.mill], photoHash });
  log(`job ${jobId}: print started and done`);
}

// ---------------------------------------------------------------- main

async function main() {
  await call("GET", "/health").catch(() => {
    throw new Error(`Cannot reach the API at ${API}. Start it first (see the top of this file).`);
  });
  await nameRecords();
  await fund();
  const shared = await sharedFiles();
  const fee = Number((await text(NAMES.verifier, "eth.fabswarm.verifier.price")) ?? "10000000");
  const salt = (): Hex => `0x${randomBytes(32).toString("hex")}`;

  // job 1: the whole cycle, with the refusal
  const main1 = await postJob(shared, 500_000_000, STEP); // 5 HBAR
  const entries1: Entry[] = [];
  for (const name of [NAMES.d1, NAMES.d2, NAMES.d3]) {
    const f = await layoutAndReport(main1.jobId, name, shared.draftHash, shared.rulesHash, true);
    entries1.push({ name, ...f, salt: salt(), pass: true });
  }

  // job 2 runs beside it: one layout that fails, so the bounty comes back
  let job2: { jobId: number; commitDl: number; revealDl: number; scoreDl: number } | null = null;
  const entries2: Entry[] = [];
  if (!SKIP_REFUND) {
    job2 = await postJob(shared, 200_000_000, STEP); // 2 HBAR
    const f = await layoutAndReport(job2.jobId, NAMES.d1, shared.draftHash, shared.rulesHash, false);
    entries2.push({ name: NAMES.d1, ...f, salt: salt(), pass: false });
  }

  await commitAll(main1.jobId, entries1);
  if (job2) await commitAll(job2.jobId, entries2);

  await sleepUntil(main1.commitDl);
  await revealAndScore(main1.jobId, entries1, fee);
  if (job2) await revealAndScore(job2.jobId, entries2, fee);

  await sleepUntil(main1.scoreDl);
  const finalized = await call<{ winner: string }>("POST", `/jobs/${main1.jobId}/finalize`, { caller: clientAddress });
  log(`job ${main1.jobId}: finalized, winner ${finalized.winner}`);
  if (job2) {
    await sleepUntil(job2.scoreDl);
    await call("POST", `/jobs/${job2.jobId}/refund`, { caller: clientAddress });
    log(`job ${job2.jobId}: nobody passed, bounty refunded`);
  }

  const winner = entries1.reduce((a, b) => (b.features.areaMm2 < a.features.areaMm2 ? b : a));
  const quotes = await quoteCheck(main1.jobId, winner.features, shared.rules);
  const mill = quotes.find((q) => q.name === NAMES.mill && q.ok);
  if (mill) await payAndPrint(main1.jobId, shared.photoHash, mill);

  // job 3: left open, in its commit window
  if (!SKIP_OPEN) {
    const open = await postJob(shared, 100_000_000, 300); // 1 HBAR, a 5 minute commit window
    const f = await layoutAndReport(open.jobId, NAMES.d1, shared.draftHash, shared.rulesHash, true);
    await call("POST", `/jobs/${open.jobId}/commit`, { designer: ADDRESS[NAMES.d1], commitment: commitment(open.jobId, ADDRESS[NAMES.d1]!, f.layoutHash, salt()) });
    log(`job ${open.jobId}: left open for designers (one has committed)`);
  }

  log("\nDone. Look at it:");
  for (const p of ["/", `/jobs/${main1.jobId}`, "/flow", `/m/${NAMES.sim}`, `/m/${NAMES.mill}`, "/kit"]) log(`  http://localhost:3000${p}`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
