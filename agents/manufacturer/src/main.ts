// Start a manufacturer agent: `pnpm -F @fabswarm/manufacturer start -- --name mill.fabswarm.eth --simulate` (see cli.ts).
// With `--machine grbl` or `--machine marlin` the print is made by the real machine (@fabswarm/machine). The serial port is opened only when a print starts, so
// the agent starts, answers /health and quotes with the machine unplugged.
// Chain mode: with PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS both set, the board and the payment verifier come from the
// chain (adapter-evm's chainPortsFromEnv, signing with PCBX_AGENT_KEY); files and the registry still use the API.
// Tachi: PCBX_CHAIN=tachi puts the board on Tachi signet (adapter-tachi, from deploy/tachi/signet.json) and takes each print
// as x402 in tFAB from the client's AgentWallet, settled on Tachi BEFORE the print starts. Needs PCBX_X402_CLAIMS_FILE.
import { chainModeFromEnv, chainPortsFromEnv, ChainConfigError, type ChainPorts } from "@fabswarm/adapter-evm";
import type { TachiPorts } from "@fabswarm/adapter-tachi/agent";
import { describeRegistry, registryFromEnv } from "@fabswarm/adapter-ens";
import { openX402FileClaims, X402ConfigError, x402SellerFromEnv } from "@fabswarm/adapter-x402";
import { HttpFiles, HttpJobBoard, HttpRegistry, LedgerVerifier, withApiToken } from "@fabswarm/core";
import { createGrblMachine, loadMachineConfig, MachineConfigError } from "@fabswarm/machine";
import { MemoryClaims } from "@fabswarm/core/server";
import { serve } from "@hono/node-server";
import { runPipeline } from "@fabswarm/pipeline-client";
import { privateKeyToAccount } from "viem/accounts";
import { createManufacturer, errorLabel, type Machine, type ManufacturerX402 } from "./app.ts";
import { CliError, parseCli } from "./cli.ts";
import { JournalError, PrintJournal } from "./journal.ts";
import { progressBridge } from "./machine-bridge.ts";
import { manualMachine } from "./manual.ts";

let cli;
try {
  cli = parseCli(process.argv.slice(2), process.env);
} catch (e) {
  if (!(e instanceof CliError)) throw e;
  console.error(e.message);
  process.exit(1);
}

const address = privateKeyToAccount(cli.key).address.toLowerCase() as `0x${string}`;
const files = new HttpFiles(cli.apiUrl, withApiToken(fetch, cli.apiUrl, process.env.PCBX_API_TOKEN));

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

let machine: Machine | undefined;
if (cli.machine?.kind === "manual") {
  // An operator makes the board (manual.ts): fab files out to a folder, the finished board's photo back in, its hash on chain.
  machine = manualMachine({ dir: cli.machine.dir, files });
  console.log(`MANUAL MACHINE: paid jobs' fab files go to ${cli.machine.dir}/job-<id>/; PrintDone waits for photo.jpg or photo.png of the finished board there`);
} else if (cli.machine) {
  try {
    const cfg = await loadMachineConfig(cli.machine.configPath, { armedFile: cli.machine.armedFile });
    if (cfg.firmware !== cli.machine.kind) throw new MachineConfigError(`--machine ${cli.machine.kind} but ${cli.machine.configPath} says firmware "${cfg.firmware}": they must agree`);
    const bridge = progressBridge(); // the driver's progress goes to the print that is running (status endpoint, journal)
    machine = bridge.wrap(createGrblMachine(cfg, { files, log: (line) => console.log(line), onProgress: bridge.onProgress }));
    console.log(`REAL MACHINE (${cli.machine.kind} driver) on ${cfg.serial.device} @ ${cfg.serial.baud}${cfg.firmware === "marlin" ? `, spindle relay on ${cfg.marlin.relay.device} @ ${cfg.marlin.relay.baud}` : ""}, operations ${cfg.operations.join("+")}, bed X ${cfg.limits.x.join("..")} Y ${cfg.limits.y.join("..")} mm, arm file ${cfg.arm.file} (valid ${cfg.arm.maxAgeMs} ms after a touch)`);
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    console.error(e.message);
    process.exit(1);
  }
}

// The record of which boards the machine already cut. A journal that cannot be opened stops the agent: without it a restart
// could not tell a never-started board from a milled one.
let journal: PrintJournal | undefined;
if (cli.journalFile) {
  try {
    journal = PrintJournal.open(cli.journalFile);
    console.log(`print journal: ${cli.journalFile}`);
  } catch (e) {
    if (!(e instanceof JournalError)) throw e;
    console.error(e.message);
    process.exit(1);
  }
}

let ensRegistry;
try {
  ensRegistry = registryFromEnv(process.env); // PCBX_REGISTRY=ens: quote against the rate card on ENS and its Sepolia block
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
console.log(`registry: ${describeRegistry(process.env)}`);

// PCBX_PAYMENTS=x402: the print is paid by a signed Hedera transfer, settled by the facilitator BEFORE the print starts.
// Needs PCBX_X402_FACILITATOR_URL and a claim store that survives restarts, this agent's only one (PCBX_X402_CLAIMS_FILE,
// or <journal file>.x402-claims.json when it has a journal).
const payments = (process.env.PCBX_PAYMENTS ?? "").trim();
if (payments && payments !== "x402") {
  console.error(`PCBX_PAYMENTS=${payments} is not known; the only value is x402 (leave it unset for the ledger / chain payments).`);
  process.exit(1);
}
let x402: ManufacturerX402 | undefined;
let gate;
if (tachi) {
  const claimsFile = (process.env.PCBX_X402_CLAIMS_FILE ?? "").trim() || (cli.journalFile ? `${cli.journalFile}.x402-claims.json` : "");
  if (!claimsFile) {
    console.error("PCBX_CHAIN=tachi needs PCBX_X402_CLAIMS_FILE (or a print journal): the claim store of spent payments must survive a restart.");
    process.exit(1);
  }
  gate = await tachi.sellerGate({ claimsFile, settle: "before" });
} else if (payments === "x402") {
  const claimsFile = (process.env.PCBX_X402_CLAIMS_FILE ?? "").trim() || (cli.journalFile ? `${cli.journalFile}.x402-claims.json` : "");
  if (!claimsFile) {
    console.error("PCBX_PAYMENTS=x402 needs PCBX_X402_CLAIMS_FILE (or a print journal): the claim store of spent payments must survive a restart.");
    process.exit(1);
  }
  try {
    x402 = { ...x402SellerFromEnv(process.env), claims: await openX402FileClaims(claimsFile) };
  } catch (e) {
    if (!(e instanceof X402ConfigError)) throw e;
    console.error(e.message);
    process.exit(1);
  }
}

const m = createManufacturer(
  { name: cli.name, address, cheat: cli.cheat, simulate: cli.simulate, printSeconds: cli.printSeconds },
  {
    board: tachi?.board ?? chain?.board ?? new HttpJobBoard(cli.apiUrl),
    registry: ensRegistry ?? new HttpRegistry(cli.apiUrl),
    files,
    ...(machine ? { machine } : {}),
    ...(journal ? { journal } : {}),
    ...(gate
      ? { gate, network: tachi!.network, asset: tachi!.asset }
      : x402
      ? { x402 }
      : {
          paymentVerifier: chain?.paymentVerifier ?? new LedgerVerifier(cli.apiUrl),
          claims: new MemoryClaims(), // after a restart resume() continues paid prints; the board refuses a second payment anyway
        }),
    ...(chain && !x402 ? { network: chain.network, asset: chain.asset } : {}), // quotes name the chain; ChainPaymentVerifier insists on it
    runPipeline,
    image: cli.image,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  },
);
const resumed = await m.resume().catch((e) => (console.error("resume failed:", errorLabel(e)), 0));
serve({ fetch: m.app.fetch, port: cli.port, hostname: process.env.PCBX_HOST ?? "127.0.0.1" }, (info) =>
  console.log(`fabswarm manufacturer ${cli.name} (${address})${cli.cheat > 1 ? ` CHEATING x${cli.cheat}` : ""} listening on http://localhost:${info.port} (api: ${cli.apiUrl}${x402 ? ", payments: x402 on hedera:testnet" : ""}${tachi ? `, Tachi signet: board ${tachi.deployment.board}, x402 in tFAB ${tachi.asset}` : ""}${chain ? `, chain mode: ${chain.network}, contract ${process.env.PCBX_JOBBOARD_ADDRESS?.trim().toLowerCase()}` : ""}, resumed ${resumed} print(s))`),
);
