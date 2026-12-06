// Command line and environment of the manufacturer agent, parsed without side effects so it can be tested.
//
//   node src/main.ts --name mill.fabswarm.eth --simulate            the honest mill (print simulated)
//   node src/main.ts --name sim.fabswarm.eth --simulate --cheat     the SIMULATED cheater: charges x1.4 its own rate card
//   node src/main.ts --name sim.fabswarm.eth --simulate --cheat 1.25
//   node src/main.ts --name mill.fabswarm.eth --machine grbl         the REAL mill (G-code over USB serial); see packages/machine/README.md
//   node src/main.ts --name mill.fabswarm.eth --machine marlin       the REAL Ender 3 (Marlin, spindle on an Arduino relay; issue #25)
//   node src/main.ts --name mill.fabswarm.eth --machine manual       an OPERATOR makes the board (see manual.ts); PrintDone = its photo's hash
//
// Exactly one of --simulate and --machine grbl|marlin|manual is required. A real machine is always honest: --cheat is refused with it.
// The machine config's `firmware` must match the --machine flag (checked at startup in main.ts).
//
// Env: PCBX_AGENT_KEY (required), PCBX_API_URL (http://localhost:8787), PORT, PCBX_PIPELINE_IMAGE (fabswarm-pipeline:dev),
// PCBX_PRINT_SECONDS (8, how long a simulated print takes).
// With --machine manual: PCBX_MANUAL_DIR (the operator's folder; default <state dir>/manual). With --machine grbl|marlin: PCBX_MACHINE_CONFIG (required: path to the machine's JSON config), PCBX_ARMED_FILE (the operator's arm file;
// overrides arm.file in that config).
// Print journal (the record of which boards the machine already cut; see journal.ts): PCBX_JOURNAL_FILE is the file itself,
// PCBX_DATA_DIR the directory for <name>.journal.json (default: the user's state directory). A real machine always has one; the
// simulated manufacturer keeps none unless PCBX_JOURNAL_FILE is set.
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

export const DEFAULT_CHEAT = 1.4;

export interface Cli {
  name: string;
  cheat: number;
  simulate: boolean;
  machine?: { kind: "grbl" | "marlin"; configPath: string; armedFile?: string } | { kind: "manual"; dir: string }; // set instead of `simulate`
  port: number;
  apiUrl: string;
  image: string;
  printSeconds: number;
  journalFile?: string; // always set with `machine`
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
      options: { name: { type: "string" }, simulate: { type: "boolean" }, machine: { type: "string" }, cheat: { type: "string" }, port: { type: "string" } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    throw new CliError((e as Error).message);
  }
  const name = values.name ?? "";
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) throw new CliError("--name <registry name> is required, e.g. --name mill.fabswarm.eth");
  if (values.machine !== undefined && values.machine !== "grbl" && values.machine !== "marlin" && values.machine !== "manual") {
    throw new CliError(`--machine must be "grbl" (a GRBL mill over USB serial), "manual" (an operator makes the board) or "marlin" (the Ender 3 with its relay spindle), got ${JSON.stringify(values.machine)}`);
  }
  if (values.simulate && values.machine !== undefined) throw new CliError("choose either --simulate or --machine grbl|marlin|manual, not both");
  if (!values.simulate && values.machine === undefined) throw new CliError("pass --simulate (the print is simulated by waiting), --machine grbl|marlin (the real machine) or --machine manual (an operator makes it)");
  let machine: Cli["machine"];
  if (values.machine === "manual") {
    machine = { kind: "manual", dir: env.PCBX_MANUAL_DIR || join(env.PCBX_DATA_DIR || stateDir(env), "manual") };
    if (values.cheat !== undefined) throw new CliError("--cheat is for the simulated manufacturer only: a real board is always made honestly");
  } else if (values.machine !== undefined) {
    const configPath = env.PCBX_MACHINE_CONFIG ?? "";
    if (configPath === "") throw new CliError(`--machine ${values.machine} needs PCBX_MACHINE_CONFIG: the path to the machine's JSON config (see packages/machine/README.md)`);
    machine = { kind: values.machine as "grbl" | "marlin", configPath, ...(env.PCBX_ARMED_FILE ? { armedFile: env.PCBX_ARMED_FILE } : {}) };
    if (values.cheat !== undefined) throw new CliError("--cheat is for the simulated manufacturer only: a real machine is always honest");
  }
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
  const journalFile = env.PCBX_JOURNAL_FILE || (machine ? journalPath(name, env) : undefined);
  return {
    ...(journalFile ? { journalFile } : {}),
    name, cheat, simulate: machine === undefined, ...(machine ? { machine } : {}), port, apiUrl: env.PCBX_API_URL ?? "http://localhost:8787", image: env.PCBX_PIPELINE_IMAGE ?? "fabswarm-pipeline:dev", printSeconds, key: key as `0x${string}`,
  };
}

// The journal file of a real machine named `name` (the same rule for the agent and the operator's journal command).
export function journalPath(name: string, env: Record<string, string | undefined>): string {
  return env.PCBX_JOURNAL_FILE || join(env.PCBX_DATA_DIR || stateDir(env), `${name}.journal.json`);
}

// Where per-user state lives: XDG_STATE_HOME or ~/.local/state, %LOCALAPPDATA% on Windows; under a fabswarm/manufacturer folder.
function stateDir(env: Record<string, string | undefined>): string {
  const base = process.platform === "win32" ? env.LOCALAPPDATA || join(homedir(), "AppData", "Local") : env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(base, "fabswarm", "manufacturer");
}
