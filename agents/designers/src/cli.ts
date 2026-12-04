// Command line and environment of the designer agent, parsed without side effects so it can be tested.
//   node src/main.ts --strategy naive|greedy|llm
// Env: PCBX_AGENT_KEY (required), PCBX_API_URL (http://localhost:8787), PCBX_KIT_HOME (the kit's state: salts, budget),
// PCBX_PIPELINE_IMAGE (fabswarm-pipeline:dev), PCBX_WORK_DIR (scratch for layouts, default under the OS temp dir),
// PCBX_POLL_SECONDS (5), PCBX_MAX_DESIGNS_PER_HOUR (the cost cap: default 10 for llm, no cap otherwise; 0 = no cap),
// and for --strategy llm: LLM_BASE_URL, LLM_MODEL, LLM_API_KEY (optional; never logged).
import { parseArgs } from "node:util";
import type { Strategy } from "./strategies.ts";

export interface Cli {
  strategy: Strategy;
  key: `0x${string}`;
  apiUrl: string;
  image: string;
  workDir: string | undefined;
  pollMs: number;
  maxDesignsPerHour?: number;
  llm?: { baseUrl: string; model: string; apiKey?: string };
}

export class CliError extends Error {}

// Each llm design is at most MAX_TRIES (3) model requests, so the default caps a runaway agent at 30 requests an hour.
export const DEFAULT_LLM_CAP = 10;

export function parseCli(argv: string[], env: Record<string, string | undefined>): Cli {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { strategy: { type: "string" } }, strict: true, allowPositionals: false }));
  } catch (e) {
    throw new CliError((e as Error).message);
  }
  const strategy = values.strategy;
  if (strategy !== "naive" && strategy !== "greedy" && strategy !== "llm") throw new CliError("--strategy naive|greedy|llm is required");
  const key = env.PCBX_AGENT_KEY ?? "";
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new CliError("PCBX_AGENT_KEY must be this designer's 0x-prefixed 32-byte private key");
  const poll = Number(env.PCBX_POLL_SECONDS ?? 5);
  if (!Number.isFinite(poll) || poll <= 0) throw new CliError("PCBX_POLL_SECONDS must be a number > 0");
  const capRaw = env.PCBX_MAX_DESIGNS_PER_HOUR ?? (strategy === "llm" ? String(DEFAULT_LLM_CAP) : "0");
  const cap = Number(capRaw);
  if (!Number.isInteger(cap) || cap < 0) throw new CliError("PCBX_MAX_DESIGNS_PER_HOUR must be a whole number >= 0 (0 = no cap)");
  let llm: Cli["llm"];
  if (strategy === "llm") {
    if (!env.LLM_BASE_URL || !env.LLM_MODEL) throw new CliError("--strategy llm needs LLM_BASE_URL and LLM_MODEL (and LLM_API_KEY if the endpoint wants one)");
    llm = { baseUrl: env.LLM_BASE_URL, model: env.LLM_MODEL, ...(env.LLM_API_KEY ? { apiKey: env.LLM_API_KEY } : {}) };
  }
  return {
    strategy, key: key as `0x${string}`, apiUrl: env.PCBX_API_URL ?? "http://localhost:8787", image: env.PCBX_PIPELINE_IMAGE ?? "fabswarm-pipeline:dev",
    workDir: env.PCBX_WORK_DIR, pollMs: poll * 1000, ...(cap > 0 ? { maxDesignsPerHour: cap } : {}), ...(llm ? { llm } : {}),
  };
}
