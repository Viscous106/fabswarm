// Start a manufacturer agent: `pnpm -F @pcbx/manufacturer start -- --name mill.pcbx.eth --simulate` (see cli.ts).
import { HttpFiles, HttpJobBoard, HttpRegistry, LedgerVerifier } from "@pcbx/core";
import { MemoryClaims } from "@pcbx/core/server";
import { serve } from "@hono/node-server";
import { runPipeline } from "@pcbx/pipeline-client";
import { privateKeyToAccount } from "viem/accounts";
import { createManufacturer } from "./app.ts";
import { CliError, parseCli } from "./cli.ts";

let cli;
try {
  cli = parseCli(process.argv.slice(2), process.env);
} catch (e) {
  if (!(e instanceof CliError)) throw e;
  console.error(e.message);
  process.exit(1);
}

const address = privateKeyToAccount(cli.key).address.toLowerCase() as `0x${string}`;
const m = createManufacturer(
  { name: cli.name, address, cheat: cli.cheat, simulate: cli.simulate, printSeconds: cli.printSeconds },
  {
    board: new HttpJobBoard(cli.apiUrl),
    registry: new HttpRegistry(cli.apiUrl),
    files: new HttpFiles(cli.apiUrl),
    paymentVerifier: new LedgerVerifier(cli.apiUrl),
    claims: new MemoryClaims(), // after a restart resume() continues paid prints; the board refuses a second payment anyway
    runPipeline,
    image: cli.image,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  },
);
const resumed = await m.resume().catch((e) => (console.error("resume failed:", e), 0));
serve({ fetch: m.app.fetch, port: cli.port, hostname: process.env.PCBX_HOST ?? "127.0.0.1" }, (info) =>
  console.log(`pcbx manufacturer ${cli.name} (${address})${cli.cheat > 1 ? ` CHEATING x${cli.cheat}` : ""} listening on http://localhost:${info.port} (api: ${cli.apiUrl}, resumed ${resumed} print(s))`),
);
