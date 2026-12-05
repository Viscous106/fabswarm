// Start a designer agent: `pnpm -F @fabswarm/designers start -- --strategy greedy` (see cli.ts).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chainModeFromEnv, chainPortsFromEnv, ChainConfigError, type ChainPorts } from "@fabswarm/adapter-evm";
import type { TachiPorts } from "@fabswarm/adapter-tachi/agent";
import { describeRegistry, registryFromEnv } from "@fabswarm/adapter-ens";
import { createCtx, X402_ASSET, X402_NETWORK, x402PaymentsFromEnv } from "@fabswarm/agent-kit";
import { HttpFiles, HttpRegistry, withApiToken } from "@fabswarm/core";
import { runPipeline } from "@fabswarm/pipeline-client";
import { CliError, parseCli } from "./cli.ts";
import { createRunner } from "./run.ts";

let cli;
try {
  cli = parseCli(process.argv.slice(2), process.env);
} catch (e) {
  if (!(e instanceof CliError)) throw e;
  console.error(e.message);
  process.exit(1);
}

let registry;
try {
  registry = registryFromEnv(process.env) ?? undefined;
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
// Chain mode (PCBX_CHAIN_RPC_URL + PCBX_JOBBOARD_ADDRESS): the board and the payments are the chain's, signed with this
// designer's own key; files stay on the API; the registry is the API's unless PCBX_REGISTRY=ens. The kit is told which
// network and asset to expect.
// PCBX_CHAIN=tachi: the board is on Tachi signet and the verifier fee is x402 in tFAB, signed for this designer's
// AgentWallet (whose owner set its cap and its only payee, the verifier); this designer never sends the money itself.
let chain: ChainPorts | null = null;
let tachi: TachiPorts | null = null;
try {
  if (process.env.PCBX_CHAIN?.trim()) {
    const t = await import("@fabswarm/adapter-tachi/agent"); // loaded only for Tachi
    if (t.tachiModeFromEnv(process.env)) tachi = t.tachiPortsFromEnv(process.env, { key: cli.key });
  } else if (chainModeFromEnv(process.env)) chain = await chainPortsFromEnv(process.env, { key: cli.key });
} catch (e) {
  if (!(e instanceof ChainConfigError || (e as Error).name === "TachiConfigError")) throw e;
  console.error((e as Error).message);
  process.exit(1);
}
// PCBX_PAYMENTS=x402 (chain mode only): the verifier fee is a signed Hedera transfer the verifier settles through the
// facilitator, not a transfer this designer sends itself. Settings: see packages/agent-kit/src/x402.ts.
let x402;
try {
  x402 = tachi ? null : await x402PaymentsFromEnv(process.env, cli.key);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
if (x402 && !chain) {
  console.error("PCBX_PAYMENTS=x402 needs chain mode (PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS).");
  process.exit(1);
}
const home = process.env.PCBX_KIT_HOME ? { home: process.env.PCBX_KIT_HOME } : {};
const ctx = tachi
  ? createCtx({
      apiUrl: cli.apiUrl, key: cli.key, ...home, ...(registry ? { registry } : {}), network: tachi.network, asset: tachi.asset,
      ports: { board: tachi.board, payments: tachi.payments, files: new HttpFiles(cli.apiUrl, withApiToken(fetch, cli.apiUrl, process.env.PCBX_API_TOKEN)), registry: new HttpRegistry(cli.apiUrl) },
    })
  : chain
  ? createCtx({
      apiUrl: cli.apiUrl, key: cli.key, ...home, ...(registry ? { registry } : {}), network: x402 ? X402_NETWORK : chain.network, asset: x402 ? X402_ASSET : chain.asset,
      ports: { board: chain.board, payments: x402 ?? chain.payments, files: new HttpFiles(cli.apiUrl, withApiToken(fetch, cli.apiUrl, process.env.PCBX_API_TOKEN)), registry: new HttpRegistry(cli.apiUrl) },
    })
  : createCtx({ apiUrl: cli.apiUrl, key: cli.key, ...home, ...(registry ? { registry } : {}) });
const workRoot = cli.workDir ?? mkdtempSync(join(tmpdir(), "fabswarm-designer-"));
const name = ctx.account.address.toLowerCase();
const runner = createRunner({
  ctx, strategy: cli.strategy, runPipeline, image: cli.image, workRoot, ...(cli.llm ? { llm: cli.llm } : {}),
  ...(cli.maxDesignsPerHour ? { maxDesignsPerHour: cli.maxDesignsPerHour } : {}),
  log: (line) => console.log(`[${new Date().toISOString()}] ${line}`),
});
const stop = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => stop.abort());
console.log(`fabswarm designer ${name} (${cli.strategy}) polling ${cli.apiUrl}${x402 ? " payments: x402" : ""}${tachi ? ` (Tachi signet: board ${tachi.deployment.board}, fees as x402 in tFAB)` : ""}${chain ? ` (chain mode: ${chain.network}, contract ${process.env.PCBX_JOBBOARD_ADDRESS?.trim().toLowerCase()})` : ""} every ${cli.pollMs / 1000}s; ${cli.maxDesignsPerHour ? `at most ${cli.maxDesignsPerHour} designs per hour` : "no design cap"}; registry: ${describeRegistry(process.env)}; work in ${workRoot}`);
await runner.loop({ signal: stop.signal, pollMs: cli.pollMs });
console.log("designer stopped");
