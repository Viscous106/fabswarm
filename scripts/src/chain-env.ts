// The keys file (.env.local) holds keys and the operator token, nothing about a chain. Chain settings in it would silently
// change what later runs do: the autopilot merges the file into its environment (and would post a job on that chain and pay the
// bounty from the client key), the seed would stop using the faucet, and `make demo-chain` would disagree with its own anvil.
// So demo.sh, seed.ts, autopilot.ts and external-check.ts refuse them there. Set them in the SHELL environment, or in a
// separate file the shell loads explicitly (`set -a; . ./.env.hedera; set +a`).
//
//   node scripts/src/chain-env.ts    exit 1 with the reason when the keys file (PCBX_ENV_FILE, default .env.local) has any
import { readFileSync } from "node:fs";

// Every PCBX_CHAIN_* (RPC URL, id, units, start block, indexer tuning, the mode switches) and the contract address.
const isChainVar = (name: string) => name.startsWith("PCBX_CHAIN_") || name === "PCBX_JOBBOARD_ADDRESS";

// Scans the file's TEXT, not parseEnv's result: demo.sh SOURCES the keys file, so whatever bash would set must be seen however it is
// spelled: `export NAME=...`, blanks or tabs around, CRLF line endings, a quoted or an empty value (an empty one still shadows the
// shell). parseEnv would key `export NAME` under another name and miss it.
export function chainVarsInKeysText(text: string): string[] {
  const names = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.trim(); // CRLF's \r, blanks and tabs
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue; // not an assignment
    const name = line.slice(0, eq).trim().replace(/^export\s+/, "").trim();
    if (isChainVar(name)) names.add(name);
  }
  return [...names].sort();
}

// Names only: a value could be a hosted RPC URL with an API key in it.
export function keysFileRefusal(envFile: string, names: string[]): string {
  return [
    `${names.join(", ")} ${names.length > 1 ? "are" : "is"} set in the keys file (${envFile}). The keys file must hold keys only:`,
    "a chain setting there would send later runs (the autopilot, the seed, `make demo`) to that chain without asking.",
    "Remove it from the file and set it in the shell instead, or in a separate git-ignored file you load on purpose:",
    "  set -a; . ./.env.hedera; set +a",
  ].join("\n");
}

export function refuseChainVarsInKeysFile(envFile: string, text: string): void {
  const names = chainVarsInKeysText(text);
  if (names.length) throw new Error(keysFileRefusal(envFile, names));
}

if (import.meta.main) {
  const envFile = process.env.PCBX_ENV_FILE ?? ".env.local";
  try {
    refuseChainVarsInKeysFile(envFile, readFileSync(envFile, "utf8"));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
