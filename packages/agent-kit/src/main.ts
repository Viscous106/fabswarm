#!/usr/bin/env node
// The `fabswarm-kit` command: the kit as an MCP server over stdio.
//   claude mcp add --env PCBX_AGENT_KEY=0x... --transport stdio fabswarm -- node packages/agent-kit/dist/main.js
// Env: PCBX_AGENT_KEY (required, 0x + 32-byte private key), PCBX_API_URL (http://localhost:8787),
//      PCBX_KIT_HOME (~/.fabswarm-kit), PCBX_BUDGET (JSON, any of maxPerBoard/maxPerDay/maxBounty/askHumanAbove in tinybars).
// Chain mode: with PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS both set (PCBX_CHAIN_ID and PCBX_CHAIN_UNITS optional), the
// board and the payments are the chain's, signed with PCBX_AGENT_KEY; files and the registry stay on the API. A budget in
// chain mode counts value only, not gas. PCBX_RATINGS_ADDRESS (chain mode) is the Ratings contract next to the board: get_quotes
// shows each manufacturer's on-chain rating and rate_job writes this client's ratings (Tachi: the deployment's Ratings, if any).
// PCBX_PAYMENTS=x402 (chain mode only) pays fees and prints as x402 on Hedera testnet: see x402.ts.
// Tachi: PCBX_CHAIN=tachi puts the board on Tachi signet (bounties in tFAB) and pays fees and prints as x402 from this
// agent's AgentWallet (deploy/tachi/signet.json); PCBX_AGENT_KEY must be one of the even-y keys `tachi keys` made.
// stdout is the MCP channel: everything for humans goes to stderr.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { chainModeFromEnv, chainPortsFromEnv, ChainConfigError, type ChainPorts } from "@fabswarm/adapter-evm";
import type { TachiPorts } from "@fabswarm/adapter-tachi/agent";
import { HttpFiles, HttpRegistry, withApiToken } from "@fabswarm/core";
import { describeRegistry, registryFromEnv } from "@fabswarm/adapter-ens";
import { createCtx } from "./ctx.ts";
import { X402_ASSET, X402_NETWORK, x402PaymentsFromEnv } from "./x402.ts";
import { createServer } from "./server.ts";

const uint = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const BudgetEnv = z.strictObject({ maxPerBoard: uint, maxPerDay: uint, maxBounty: uint, askHumanAbove: uint }).partial();

function die(message: string): never {
  console.error(message);
  process.exit(1);
}

const key = process.env.PCBX_AGENT_KEY ?? "";
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) die("PCBX_AGENT_KEY must be the agent's 0x-prefixed 32-byte private key (64 hex digits).");

let policy: z.infer<typeof BudgetEnv> = {};
if (process.env.PCBX_BUDGET) {
  try {
    policy = BudgetEnv.parse(JSON.parse(process.env.PCBX_BUDGET));
  } catch (e) {
    die(`PCBX_BUDGET must be JSON like {"maxPerBoard":200000000} with whole-tinybar limits: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const apiUrl = process.env.PCBX_API_URL ?? "http://localhost:8787";
let registry;
try {
  registry = registryFromEnv(process.env) ?? undefined; // PCBX_REGISTRY=ens: read rate cards from ENS ourselves, not via the API
} catch (e) {
  die((e as Error).message);
}
let chain: ChainPorts | null = null;
let tachi: TachiPorts | null = null;
try {
  if (process.env.PCBX_CHAIN?.trim()) {
    const t = await import("@fabswarm/adapter-tachi/agent"); // loaded only for Tachi
    if (t.tachiModeFromEnv(process.env)) tachi = t.tachiPortsFromEnv(process.env, { key });
  } else if (chainModeFromEnv(process.env)) chain = await chainPortsFromEnv(process.env, { key: key as `0x${string}` });
} catch (e) {
  if (!(e instanceof ChainConfigError || (e as Error).name === "TachiConfigError")) throw e;
  die((e as Error).message);
}
let x402;
try {
  x402 = tachi ? null : await x402PaymentsFromEnv(process.env, key);
} catch (e) {
  die((e as Error).message);
}
if (x402 && !chain) die("PCBX_PAYMENTS=x402 needs chain mode (PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS): x402 settles the fee and the print, the bounty and the payout stay on the JobBoard.");
const home = process.env.PCBX_KIT_HOME ? { home: process.env.PCBX_KIT_HOME } : {};
const ratingsPort = tachi?.ratings ?? chain?.ratings;
const ratings = ratingsPort ? { ratings: ratingsPort } : {};
// PCBX_ESCROW_ADDRESS: chain.payments LOCKS the print in PrintEscrow; release_print pays it out after PrintDone (not with x402)
const escrow = chain?.escrow && !x402 ? { escrow: chain.escrow } : {};
const ctx = tachi
  ? createCtx({
      apiUrl, key: key as `0x${string}`, policy, ...home, ...ratings, ...(registry ? { registry } : {}), network: tachi.network, asset: tachi.asset,
      ports: { board: tachi.board, payments: tachi.payments, files: new HttpFiles(apiUrl, withApiToken(fetch, apiUrl, process.env.PCBX_API_TOKEN)), registry: new HttpRegistry(apiUrl) },
    })
  : chain
  ? createCtx({
      apiUrl, key: key as `0x${string}`, policy, ...home, ...ratings, ...escrow, ...(registry ? { registry } : {}), network: x402 ? X402_NETWORK : chain.network, asset: x402 ? X402_ASSET : chain.asset,
      ports: { board: chain.board, payments: x402 ?? chain.payments, files: new HttpFiles(apiUrl, withApiToken(fetch, apiUrl, process.env.PCBX_API_TOKEN)), registry: new HttpRegistry(apiUrl) },
    })
  : createCtx({ apiUrl, key: key as `0x${string}`, policy, ...home, ...(registry ? { registry } : {}) });
if (ctx.budget.fault) console.error(`warning: ${ctx.budget.fault.message}`); // the server still starts: every paying tool refuses and shows this

const server = createServer(ctx);
await server.connect(new StdioServerTransport());
console.error(`fabswarm agent kit ${ctx.account.address} connected (api: ${apiUrl}${tachi ? `, Tachi signet: board ${tachi.deployment.board}` : ""}${chain ? `, chain mode: ${chain.network}, contract ${process.env.PCBX_JOBBOARD_ADDRESS?.trim().toLowerCase()}` : ""}; registry: ${describeRegistry(process.env)}${ratingsPort ? "; ratings on chain" : ""})`);
