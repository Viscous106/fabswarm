// Start the verifier: `pnpm -F @fabswarm/verifier start`.
// Env: PCBX_AGENT_KEY (required: the verifier's private key; its address is the only one the job board accepts
// scores from), PCBX_API_URL (http://localhost:8787), PORT (8788), PCBX_PIPELINE_IMAGE (fabswarm-pipeline:dev),
// PCBX_VERIFIER_NAME (verifier.fabswarm.eth), PCBX_VERIFIER_CONCURRENCY (2), PCBX_SCORE_MARGIN_SECONDS (20).
// State: PCBX_VERIFIER_STATE_FILE (optional; default none = in memory) is a JSON file keeping the run counts per
// (job, designer) and the consumed payment references across restarts, so a restart neither resets the 3-runs-per-fee
// cap nor forgets a spent fee reference. Written atomically (temp file, fsync, rename); entries are pruned a week
// after the job's score deadline. A file that is not valid state makes the verifier refuse to start (exit 1), never
// reset it.
// x402 mode: PCBX_PAYMENTS=x402 makes the fee a signed Hedera transfer settled by the facilitator after the check ran
// (adapter-x402). Needs PCBX_X402_FACILITATOR_URL (e.g. https://x402.org/facilitator) and a state file: the claim store
// (default <state file>.x402-claims.json, or PCBX_X402_CLAIMS_FILE) must survive restarts and be this verifier's only one.
// Chain mode: with PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS both set, the board and the payment verifier come from
// the chain (adapter-evm's chainPortsFromEnv, signing with PCBX_AGENT_KEY) instead of the API; files and the registry
// still use the API. Setting only one of the two is refused.
// Tachi: PCBX_CHAIN=tachi puts the board on Tachi signet (adapter-tachi, from deploy/tachi/signet.json) and takes the fee as
// x402 in tFAB from the designer's AgentWallet, settled on Tachi AFTER the check ran. Needs PCBX_VERIFIER_STATE_FILE.
import { chainModeFromEnv, chainPortsFromEnv, ChainConfigError, type ChainPorts } from "@fabswarm/adapter-evm";
import type { TachiPorts } from "@fabswarm/adapter-tachi/agent";
import { describeRegistry, registryFromEnv } from "@fabswarm/adapter-ens";
import { openX402FileClaims, X402ConfigError, x402SellerFromEnv } from "@fabswarm/adapter-x402";
import { HttpFiles, HttpJobBoard, HttpRegistry, LedgerVerifier, withApiToken } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { serve } from "@hono/node-server";
import { runPipeline } from "@fabswarm/pipeline-client";
import { privateKeyToAccount } from "viem/accounts";
import { createVerifierApp, GATE_HANDLER_BUDGET_SECONDS, type VerifierX402 } from "./app.ts";
import { openVerifierState, StateFileError, type VerifierState } from "./state.ts";

const key = process.env.PCBX_AGENT_KEY ?? "";
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
  console.error("PCBX_AGENT_KEY must be the verifier's 0x-prefixed 32-byte private key.");
  process.exit(1);
}
const apiUrl = process.env.PCBX_API_URL ?? "http://localhost:8787";
const address = privateKeyToAccount(key as `0x${string}`).address.toLowerCase() as `0x${string}`;
const port = Number(process.env.PORT ?? 8788);

let ensRegistry;
try {
  ensRegistry = registryFromEnv(process.env);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
console.log(`registry: ${describeRegistry(process.env)}`);

let chain: ChainPorts | null = null;
let tachi: TachiPorts | null = null;
try {
  if (process.env.PCBX_CHAIN?.trim()) {
    const t = await import("@fabswarm/adapter-tachi/agent"); // loaded only for Tachi
    if (t.tachiModeFromEnv(process.env)) tachi = t.tachiPortsFromEnv(process.env, { key });
  } else if (chainModeFromEnv(process.env)) chain = await chainPortsFromEnv(process.env, { key: key as `0x${string}` });
} catch (e) {
  if (!(e instanceof ChainConfigError || (e as Error).name === "TachiConfigError")) throw e;
  console.error((e as Error).message);
  process.exit(1);
}

const stateFile = (process.env.PCBX_VERIFIER_STATE_FILE ?? "").trim();
let state: VerifierState | null = null;
if (stateFile) {
  try {
    state = await openVerifierState(stateFile);
  } catch (e) {
    if (!(e instanceof StateFileError)) throw e;
    console.error(e.message);
    process.exit(1);
  }
}

const payments = (process.env.PCBX_PAYMENTS ?? "").trim();
if (payments && payments !== "x402") {
  console.error(`PCBX_PAYMENTS=${payments} is not known; the only value is x402 (leave it unset for the ledger / chain payments).`);
  process.exit(1);
}
let x402: VerifierX402 | undefined;
let gate;
if (tachi) {
  if (!stateFile) {
    console.error("PCBX_CHAIN=tachi needs PCBX_VERIFIER_STATE_FILE: the claim store of spent payments must survive a restart.");
    process.exit(1);
  }
  const claimsFile = (process.env.PCBX_X402_CLAIMS_FILE ?? "").trim() || `${stateFile}.tachi-claims.json`;
  gate = await tachi.sellerGate({ claimsFile, settle: "after", handlerBudgetSeconds: GATE_HANDLER_BUDGET_SECONDS });
} else if (payments === "x402") {
  if (!stateFile) {
    console.error("PCBX_PAYMENTS=x402 needs PCBX_VERIFIER_STATE_FILE: the claim store of spent payments must survive a restart, or a settled payment could be replayed.");
    process.exit(1);
  }
  try {
    x402 = { ...x402SellerFromEnv(process.env), claims: await openX402FileClaims((process.env.PCBX_X402_CLAIMS_FILE ?? "").trim() || `${stateFile}.x402-claims.json`) };
  } catch (e) {
    if (!(e instanceof X402ConfigError)) throw e;
    console.error(e.message);
    process.exit(1);
  }
}

const app = createVerifierApp({
  board: tachi?.board ?? chain?.board ?? new HttpJobBoard(apiUrl),
  registry: ensRegistry ?? new HttpRegistry(apiUrl),
  files: new HttpFiles(apiUrl, withApiToken(fetch, apiUrl, process.env.PCBX_API_TOKEN)),
  ...(gate
    ? { gate, network: tachi!.network, asset: tachi!.asset }
    : x402
    ? { x402 }
    : {
        paymentVerifier: chain?.paymentVerifier ?? new LedgerVerifier(apiUrl),
        claims: state?.claims ?? new MemoryClaims(), // without PCBX_VERIFIER_STATE_FILE a restart forgets consumed references and run counts
      }),
  ...(state ? { runCounts: state.runs } : {}),
  address,
  ...(chain && !x402 ? { network: chain.network, asset: chain.asset } : {}), // the fee quote names the chain; ChainPaymentVerifier insists on it
  name: process.env.PCBX_VERIFIER_NAME ?? "verifier.fabswarm.eth",
  image: process.env.PCBX_PIPELINE_IMAGE ?? "fabswarm-pipeline:dev",
  runPipeline,
  now: () => Math.floor(Date.now() / 1000),
  maxConcurrent: Number(process.env.PCBX_VERIFIER_CONCURRENCY ?? 2),
  scoreMarginSeconds: Number(process.env.PCBX_SCORE_MARGIN_SECONDS ?? 20),
});
serve({ fetch: app.fetch, port, hostname: process.env.PCBX_HOST ?? "127.0.0.1" }, (info) => console.log(`fabswarm verifier ${address} listening on http://localhost:${info.port} (api: ${apiUrl}${state ? `, state: ${stateFile}` : ""}${x402 ? ", payments: x402 on hedera:testnet" : ""}${tachi ? `, Tachi signet: board ${tachi.deployment.board}, fees as x402 in tFAB ${tachi.asset}` : ""}${chain ? `, chain mode: ${chain.network}, contract ${process.env.PCBX_JOBBOARD_ADDRESS?.trim().toLowerCase()}` : ""})`));
