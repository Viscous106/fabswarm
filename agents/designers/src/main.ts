// Start a designer agent: `pnpm -F @pcbx/designers start -- --strategy greedy` (see cli.ts).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCtx } from "@pcbx/agent-kit";
import { runPipeline } from "@pcbx/pipeline-client";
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

const ctx = createCtx({ apiUrl: cli.apiUrl, key: cli.key, ...(process.env.PCBX_KIT_HOME ? { home: process.env.PCBX_KIT_HOME } : {}) });
const workRoot = cli.workDir ?? mkdtempSync(join(tmpdir(), "pcbx-designer-"));
const name = ctx.account.address.toLowerCase();
const runner = createRunner({
  ctx, strategy: cli.strategy, runPipeline, image: cli.image, workRoot, ...(cli.llm ? { llm: cli.llm } : {}),
  ...(cli.maxDesignsPerHour ? { maxDesignsPerHour: cli.maxDesignsPerHour } : {}),
  log: (line) => console.log(`[${new Date().toISOString()}] ${line}`),
});
const stop = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => stop.abort());
console.log(`pcbx designer ${name} (${cli.strategy}) polling ${cli.apiUrl} every ${cli.pollMs / 1000}s; ${cli.maxDesignsPerHour ? `at most ${cli.maxDesignsPerHour} designs per hour` : "no design cap"}; work in ${workRoot}`);
await runner.loop({ signal: stop.signal, pollMs: cli.pollMs });
console.log("designer stopped");
