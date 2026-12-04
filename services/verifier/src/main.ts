// Start the verifier: `pnpm -F @fabswarm/verifier start`.
// Env: PCBX_AGENT_KEY (required: the verifier's private key; its address is the only one the job board accepts
// scores from), PCBX_API_URL (http://localhost:8787), PORT (8788), PCBX_PIPELINE_IMAGE (fabswarm-pipeline:dev),
// PCBX_VERIFIER_NAME (verifier.fabswarm.eth), PCBX_VERIFIER_CONCURRENCY (2), PCBX_SCORE_MARGIN_SECONDS (20).
// State: PCBX_VERIFIER_STATE_FILE (optional; default none = in memory) is a JSON file keeping the run counts per
// (job, designer) and the consumed payment references across restarts, so a restart neither resets the 3-runs-per-fee
// cap nor forgets a spent fee reference. Written atomically (temp file, fsync, rename); entries are pruned a week
// after the job's score deadline. A file that is not valid state makes the verifier refuse to start (exit 1), never
// reset it.
// Chain mode: with PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS both set, the board and the payment verifier come from
// the chain (adapter-evm's chainPortsFromEnv, signing with PCBX_AGENT_KEY) instead of the API; files and the registry
// still use the API. Setting only one of the two is refused.
import { chainModeFromEnv, chainPortsFromEnv, ChainConfigError, type ChainPorts } from "@fabswarm/adapter-evm";
import { describeRegistry, registryFromEnv } from "@fabswarm/adapter-ens";
import { HttpFiles, HttpJobBoard, HttpRegistry, LedgerVerifier } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { serve } from "@hono/node-server";
import { runPipeline } from "@fabswarm/pipeline-client";
import { privateKeyToAccount } from "viem/accounts";
import { createVerifierApp } from "./app.ts";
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
try {
  if (chainModeFromEnv(process.env)) chain = await chainPortsFromEnv(process.env, { key: key as `0x${string}` });
} catch (e) {
  if (!(e instanceof ChainConfigError)) throw e;
  console.error(e.message);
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

const app = createVerifierApp({
  board: chain?.board ?? new HttpJobBoard(apiUrl),
  registry: ensRegistry ?? new HttpRegistry(apiUrl),
  files: new HttpFiles(apiUrl),
  paymentVerifier: chain?.paymentVerifier ?? new LedgerVerifier(apiUrl),
  claims: state?.claims ?? new MemoryClaims(), // without PCBX_VERIFIER_STATE_FILE a restart forgets consumed references and run counts
  ...(state ? { runCounts: state.runs } : {}),
  address,
  ...(chain ? { network: chain.network, asset: chain.asset } : {}), // the fee quote names the chain; ChainPaymentVerifier insists on it
  name: process.env.PCBX_VERIFIER_NAME ?? "verifier.fabswarm.eth",
  image: process.env.PCBX_PIPELINE_IMAGE ?? "fabswarm-pipeline:dev",
  runPipeline,
  now: () => Math.floor(Date.now() / 1000),
  maxConcurrent: Number(process.env.PCBX_VERIFIER_CONCURRENCY ?? 2),
  scoreMarginSeconds: Number(process.env.PCBX_SCORE_MARGIN_SECONDS ?? 20),
});
serve({ fetch: app.fetch, port, hostname: process.env.PCBX_HOST ?? "127.0.0.1" }, (info) => console.log(`fabswarm verifier ${address} listening on http://localhost:${info.port} (api: ${apiUrl}${state ? `, state: ${stateFile}` : ""}${chain ? `, chain mode: ${chain.network}, contract ${process.env.PCBX_JOBBOARD_ADDRESS?.trim().toLowerCase()}` : ""})`));
