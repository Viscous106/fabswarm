// Command line and environment of the manufacturer agent, parsed without side effects so it can be tested.
//
//   node src/main.ts --name mill.pcbx.eth --simulate            the honest mill (print simulated)
//   node src/main.ts --name sim.pcbx.eth --simulate --cheat     the SIMULATED cheater: charges x1.4 its own rate card
//   node src/main.ts --name sim.pcbx.eth --simulate --cheat 1.25
//
// Env: PCBX_AGENT_KEY (required), PCBX_API_URL (http://localhost:8787), PORT, PCBX_PIPELINE_IMAGE (pcbx-pipeline:dev),
// PCBX_PRINT_SECONDS (8, how long a simulated print takes).
import { parseArgs } from "node:util";

export const DEFAULT_CHEAT = 1.4;

export interface Cli {
  name: string;
  cheat: number;
  simulate: boolean;
  port: number;
  apiUrl: string;
  image: string;
  printSeconds: number;
  key: `0x${string}`;
}

export class CliError extends Error {}

export function parseCli(rawArgv: string[], env: Record<string, string | undefined>): Cli {
  // A bare `--cheat` (last, or followed by another flag) means "the demo factor"; parseArgs wants a value, so give it an empty one.
  const argv = rawArgv.map((a, i) => (a === "--cheat" && (i + 1 >= rawArgv.length || rawArgv[i + 1]!.startsWith("--")) ? "--cheat=" : a));
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { name: { type: "string" }, simulate: { type: "boolean" }, cheat: { type: "string" }, port: { type: "string" } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    throw new CliError((e as Error).message);
  }
  const name = values.name ?? "";
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) throw new CliError("--name <registry name> is required, e.g. --name mill.pcbx.eth");
  if (!values.simulate) throw new CliError("no real machine is attached yet: pass --simulate (the print is simulated by waiting)");
  const key = env.PCBX_AGENT_KEY ?? "";
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new CliError("PCBX_AGENT_KEY must be this manufacturer's 0x-prefixed 32-byte private key");

  // `--cheat` with no value is the demo default; a value must be a number above 1 (below 1 is a discount, not a cheat).
  let cheat = 1;
  if (values.cheat !== undefined) {
    cheat = values.cheat === "" ? DEFAULT_CHEAT : Number(values.cheat);
    if (!Number.isFinite(cheat) || cheat <= 1) throw new CliError("--cheat <factor> must be a number greater than 1 (default 1.4)");
  }
  const port = Number(values.port ?? env.PORT ?? 8791);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CliError("port must be 1-65535");
  const printSeconds = Number(env.PCBX_PRINT_SECONDS ?? 8);
  if (!Number.isFinite(printSeconds) || printSeconds < 0) throw new CliError("PCBX_PRINT_SECONDS must be a number >= 0");
  return {
    name, cheat, simulate: true, port, apiUrl: env.PCBX_API_URL ?? "http://localhost:8787", image: env.PCBX_PIPELINE_IMAGE ?? "pcbx-pipeline:dev", printSeconds, key: key as `0x${string}`,
  };
}
