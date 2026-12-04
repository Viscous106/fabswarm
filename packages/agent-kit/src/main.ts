#!/usr/bin/env node
// The `pcbx-kit` command: the kit as an MCP server over stdio.
//   claude mcp add --env PCBX_AGENT_KEY=0x... --transport stdio pcbx -- node packages/agent-kit/dist/main.js
// Env: PCBX_AGENT_KEY (required, 0x + 32-byte private key), PCBX_API_URL (http://localhost:8787),
//      PCBX_KIT_HOME (~/.pcbx-kit), PCBX_BUDGET (JSON, any of maxPerBoard/maxPerDay/maxBounty/askHumanAbove in tinybars).
// stdout is the MCP channel: everything for humans goes to stderr.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { describeRegistry, registryFromEnv } from "@pcbx/adapter-ens";
import { createCtx } from "./ctx.ts";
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
const ctx = createCtx({ apiUrl, key: key as `0x${string}`, policy, ...(registry ? { registry } : {}), ...(process.env.PCBX_KIT_HOME ? { home: process.env.PCBX_KIT_HOME } : {}) });
if (ctx.budget.fault) console.error(`warning: ${ctx.budget.fault.message}`); // the server still starts: every paying tool refuses and shows this

const server = createServer(ctx);
await server.connect(new StdioServerTransport());
console.error(`pcbx agent kit ${ctx.account.address} connected (api: ${apiUrl}; registry: ${describeRegistry(process.env)})`);
