// Start a manufacturer agent: `pnpm -F @pcbx/manufacturer start -- --name mill.pcbx.eth --simulate` (see cli.ts).
// With `--machine grbl` the print is made by the real mill (@pcbx/machine). The serial port is opened only when a print starts, so
// the agent starts, answers /health and quotes with the machine unplugged.
import { HttpFiles, HttpJobBoard, HttpRegistry, LedgerVerifier } from "@pcbx/core";
import { createGrblMachine, loadMachineConfig, MachineConfigError } from "@pcbx/machine";
import { MemoryClaims } from "@pcbx/core/server";
import { serve } from "@hono/node-server";
import { runPipeline } from "@pcbx/pipeline-client";
import { privateKeyToAccount } from "viem/accounts";
import { createManufacturer, type Machine } from "./app.ts";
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
const files = new HttpFiles(cli.apiUrl);

let machine: Machine | undefined;
if (cli.machine) {
  try {
    const cfg = await loadMachineConfig(cli.machine.configPath, { armedFile: cli.machine.armedFile });
    machine = createGrblMachine(cfg, { files, log: (line) => console.log(line) });
    console.log(`REAL MACHINE: GRBL on ${cfg.serial.device} @ ${cfg.serial.baud}, operations ${cfg.operations.join("+")}, bed X ${cfg.limits.x.join("..")} Y ${cfg.limits.y.join("..")} mm, arm file ${cfg.arm.file} (valid ${cfg.arm.maxAgeMs} ms after a touch)`);
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    console.error(e.message);
    process.exit(1);
  }
}

const m = createManufacturer(
  { name: cli.name, address, cheat: cli.cheat, simulate: cli.simulate, printSeconds: cli.printSeconds },
  {
    board: new HttpJobBoard(cli.apiUrl),
    registry: new HttpRegistry(cli.apiUrl),
    files,
    ...(machine ? { machine } : {}),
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
