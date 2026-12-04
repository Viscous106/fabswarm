// Start the verifier: `pnpm -F @pcbx/verifier start`.
// Env: PCBX_AGENT_KEY (required: the verifier's private key; its address is the only one the job board accepts
// scores from), PCBX_API_URL (http://localhost:8787), PORT (8788), PCBX_PIPELINE_IMAGE (pcbx-pipeline:dev),
// PCBX_VERIFIER_NAME (verifier.pcbx.eth), PCBX_VERIFIER_CONCURRENCY (2), PCBX_SCORE_MARGIN_SECONDS (20).
import { describeRegistry, registryFromEnv } from "@pcbx/adapter-ens";
import { HttpFiles, HttpJobBoard, HttpRegistry, LedgerVerifier } from "@pcbx/core";
import { MemoryClaims } from "@pcbx/core/server";
import { serve } from "@hono/node-server";
import { runPipeline } from "@pcbx/pipeline-client";
import { privateKeyToAccount } from "viem/accounts";
import { createVerifierApp } from "./app.ts";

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

const app = createVerifierApp({
  board: new HttpJobBoard(apiUrl),
  registry: ensRegistry ?? new HttpRegistry(apiUrl),
  files: new HttpFiles(apiUrl),
  paymentVerifier: new LedgerVerifier(apiUrl),
  claims: new MemoryClaims(), // restarting forgets consumed references; a designer who is already scored is refused first anyway
  address,
  name: process.env.PCBX_VERIFIER_NAME ?? "verifier.pcbx.eth",
  image: process.env.PCBX_PIPELINE_IMAGE ?? "pcbx-pipeline:dev",
  runPipeline,
  now: () => Math.floor(Date.now() / 1000),
  maxConcurrent: Number(process.env.PCBX_VERIFIER_CONCURRENCY ?? 2),
  scoreMarginSeconds: Number(process.env.PCBX_SCORE_MARGIN_SECONDS ?? 20),
});
serve({ fetch: app.fetch, port, hostname: process.env.PCBX_HOST ?? "127.0.0.1" }, (info) => console.log(`pcbx verifier ${address} listening on http://localhost:${info.port} (api: ${apiUrl})`));
