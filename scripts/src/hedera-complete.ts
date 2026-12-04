// Make the market's Hedera testnet accounts COMPLETE. x402 needs it: the facilitator's alias policy refuses a hollow payee
// and a hollow payer cannot sign a payment. A native transfer to an EVM address creates a HOLLOW account (an id, no key);
// it becomes complete the first time the key signs a transaction. This sends one 0-value transaction from each hollow
// actor to itself, then checks on the mirror node that the key is set. Funded accounts only; nothing is spent but gas.
//
//   node --env-file=.env.local scripts/src/hedera-complete.ts            complete the hollow ones
//   node --env-file=.env.local scripts/src/hedera-complete.ts --check    only report each actor's state
//   node --env-file=.env.local scripts/src/hedera-complete.ts --fund      (asks for the funder's key, hidden; or set FUNDER_KEY)
//                                  first top each actor up to its target (below), from the funder's ECDSA key, then complete.
//                                  Safe to rerun: an actor already at its target is skipped.
//                                  FUND_CLIENT_HBAR=50 lowers the client's target (default 100) when the funder holds less.

//   node --env-file=.env.local scripts/src/hedera-complete.ts --deploy
//                                  asks for the deployer's key (hidden), deploys the JobBoard for the verifier actor on Hedera testnet
//                                  with contracts/script/deploy.sh, and prints PCBX_JOBBOARD_ADDRESS and PCBX_CHAIN_START_BLOCK.
// Env: PCBX_CHAIN_RPC_URL (default https://testnet.hashio.io/api; chain 296 only, mainnet is refused),
//      PCBX_ENV_FILE-style keys: PCBX_KEY_<ACTOR> for client, d1, d2, d3, verifier, mill, sim (see keys.ts).
// It prints each actor's account id: the verifier's and the mill's are the `eth.fabswarm.hedera-account` records, and each
// agent's own id is its PCBX_HEDERA_ACCOUNT_ID.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, createWalletClient, defineChain, formatEther, http, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { parseActors } from "./keys.ts";

const MIRROR = process.env.PCBX_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com/api/v1";
const RPC = process.env.PCBX_CHAIN_RPC_URL ?? "https://testnet.hashio.io/api";
const check = process.argv.includes("--check");
const fund = process.argv.includes("--fund");
const deploy = process.argv.includes("--deploy");
const CREATE_ACCOUNT_GAS = 1_000_000n; // Hashio estimates ~700k for a transfer to a new address (a successful one on testnet used 607,856); unused gas is mostly refunded
const SELF_TX_GAS = 150_000n;
// HBAR each actor should hold (runbook step 3): the client pays bounties and prints, the rest only gas and fees.
const TARGET_HBAR: Record<string, number> = { client: Number(process.env.FUND_CLIENT_HBAR ?? 100), d1: 2, d2: 2, d3: 2, verifier: 1, mill: 1, sim: 1 };

const hedera = defineChain({ id: 296, name: "Hedera testnet", nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });

interface State {
  id: string | null;
  complete: boolean;
  balance: bigint;
}

async function state(evm: string): Promise<State> {
  const r = await fetch(`${MIRROR}/accounts/${evm}`, { signal: AbortSignal.timeout(20_000) });
  if (r.status === 404) return { id: null, complete: false, balance: 0n };
  if (!r.ok) throw new Error(`mirror node ${r.status} for ${evm}`);
  const a = (await r.json()) as { account?: string; key?: { _type?: string } | null; balance?: { balance?: number } };
  return { id: a.account ?? null, complete: a.key?._type === "ECDSA_SECP256K1", balance: BigInt(a.balance?.balance ?? 0) };
}

const chainId = await (async () => {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }), signal: AbortSignal.timeout(20_000) });
  return Number.parseInt(((await r.json()) as { result: string }).result, 16);
})();
if (chainId !== 296) {
  console.error(`refusing: ${RPC} is chain ${chainId}, this script is for Hedera testnet (296) only`);
  process.exit(1);
}

// Ask for a secret on the terminal without echoing it: one * per character, so a paste visibly landed. No shell `read` needed.
async function promptHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stderr.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve) => {
    let buf = "";
    const done = (value: string) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write(`\n(${value.length} characters read)\n`);
      resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk.replace(/\x1b\[20[01]~/g, "")) { // bracketed-paste markers (tmux, zsh) are not part of the key
        if (ch === "\r" || ch === "\n") return done(buf);
        if (ch === "\u0003") {
          process.stderr.write("\ncancelled\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          if (buf) {
            buf = buf.slice(0, -1);
            process.stderr.write("\b \b");
          }
          continue;
        }
        if (ch >= " ") {
          buf += ch;
          process.stderr.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

// The funder's / deployer's ECDSA key. Accepted: 64 hex chars with or without 0x, or the portal's DER forms. From FUNDER_KEY when
// set and non-empty, else asked for on the terminal (hidden). Never printed.
async function askKey(question: string): Promise<`0x${string}`> {
  const supplied = process.env.FUNDER_KEY?.trim() || (process.stdin.isTTY ? await promptHidden(question) : "");
  let hex = supplied.replace(/\s+/g, "").replace(/^0x/i, "");
  const lower = hex.toLowerCase();
  if (lower.length === 100 && lower.startsWith("3030020100300706052b8104000a04220420")) hex = hex.slice(-64); // PKCS8 DER
  else if (lower.length === 96 && lower.startsWith("302e0201010420") && lower.endsWith("a00706052b8104000a")) hex = hex.slice(14, 78); // SEC1 DER
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    console.error(`needs the ECDSA private key as 64 hex characters (0x optional; the portal's DER forms also work). What was read has ${hex.length} characters. Run it in a terminal and it will ask, or set FUNDER_KEY.`);
    process.exit(1);
  }
  return `0x${hex}`;
}

const actors = parseActors(process.env, "fabswarm.eth");

if (deploy) {
  const repo = join(import.meta.dirname, "..", "..");
  const verifier = actors.find((a) => a.id === "verifier")!.address;
  const key = await askKey("Deployer key (the funded ECDSA account; paste it, then press Enter; not shown): ");
  const deployer = privateKeyToAccount(key);
  const pub = createPublicClient({ chain: hedera, transport: http(RPC) });
  const have = await pub.getBalance({ address: deployer.address });
  console.log(`deployer ${deployer.address} holds ${formatEther(have)} HBAR; the JobBoard will accept scores only from the verifier ${verifier}`);
  if (have < parseEther("10")) {
    console.error("the deployer needs about 10 HBAR (the deploy costs about 7): wrong key, or fund it first");
    process.exit(1);
  }
  // The key goes only into this child's environment (forge reads it with vm.envUint); it is never an argument and never printed.
  const run = spawnSync("bash", [join(repo, "contracts", "script", "deploy.sh"), "--slow"], {
    cwd: repo, stdio: "inherit",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", RPC_URL: RPC, VERIFIER_ADDRESS: verifier, DEPLOYER_PRIVATE_KEY: key },
  });
  if (run.status !== 0) {
    console.error(`\nthe deploy failed (exit ${run.status}); forge's message is above. Nothing else was changed.`);
    process.exit(1);
  }
  const rec = JSON.parse(readFileSync(join(repo, "contracts", "broadcast", "Deploy.s.sol", "296", "run-latest.json"), "utf8")) as { receipts: { contractAddress: string | null; blockNumber: string }[] };
  const created = rec.receipts.find((r) => r.contractAddress);
  if (!created) {
    console.error("deployed, but forge's record has no contract address: read it from contracts/broadcast/Deploy.s.sol/296/run-latest.json");
    process.exit(1);
  }
  console.log(`\nDEPLOYED. Add to the environment of 'make demo-external':\n  PCBX_JOBBOARD_ADDRESS=${created.contractAddress}\n  PCBX_CHAIN_START_BLOCK=${Number.parseInt(created.blockNumber, 16)}`);
  process.exit(0);
}

if (fund) {
  const funder = privateKeyToAccount(await askKey("Funder key (paste it, then press Enter; the key is not shown): "));
  const pub = createPublicClient({ chain: hedera, transport: http(RPC) });
  const wallet = createWalletClient({ account: funder, chain: hedera, transport: http(RPC) });
  // The relay speaks weibars: 10^18 per HBAR (the mirror node and the contract see tinybars, 10^8).
  const plan: { id: string; to: `0x${string}`; send: bigint }[] = [];
  for (const a of actors) {
    const have = BigInt((await state(a.address)).balance) * 10n ** 10n;
    const want = parseEther(String(TARGET_HBAR[a.id] ?? 1));
    if (have < want) plan.push({ id: a.id, to: a.address, send: want - have });
  }
  const total = plan.reduce((n, p) => n + p.send, 0n);
  const have = await pub.getBalance({ address: funder.address });
  console.log(`funder ${funder.address} holds ${formatEther(have)} HBAR; the top-ups total ${formatEther(total)} HBAR (plus gas)`);
  if (have < total + parseEther("1")) {
    console.error("the funder cannot cover the top-ups plus gas: faucet it or lower TARGET_HBAR in this script, then rerun");
    process.exit(1);
  }
  for (const p of plan) {
    try {
      // A transfer to an address with no account makes Hedera CREATE one (a hollow account): that costs about 600k gas, far
      // above the plain-transfer estimate, and a too-low limit reverts with INSUFFICIENT_GAS. Unused gas is mostly refunded.
      const hash = await wallet.sendTransaction({ to: p.to, value: p.send, gas: CREATE_ACCOUNT_GAS });
      const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 });
      if (receipt.status !== "success") throw new Error(`the transfer was included but reverted (${hash})`); // never print "sent" for a failed one
      console.log(`sent ${formatEther(p.send)} HBAR to ${p.id} (${p.to})`);
    } catch (e) {
      console.error(`could not fund ${p.id}: ${(e as Error).message.split("\n")[0]}`);
      process.exit(1);
    }
  }
  if (plan.length === 0) console.log("every actor is already at its target");
  await new Promise((r) => setTimeout(r, 12_000)); // let the mirror node catch up before the state table below
}

let bad = 0;
console.log(`${"actor".padEnd(9)}${"account".padEnd(15)}${"state".padEnd(11)}${"HBAR".padEnd(10)}address`);
for (const actor of actors) {
  let s = await state(actor.address);
  let note = "";
  if (!s.id) note = "UNFUNDED: send HBAR to this address first";
  else if (!s.complete && !check) {
    if (s.balance === 0n) note = "no balance to pay gas";
    else {
      try {
        const client = createWalletClient({ account: privateKeyToAccount(actor.key), chain: hedera, transport: http(RPC) });
        const hash = await client.sendTransaction({ to: actor.address, value: 0n, gas: SELF_TX_GAS });
        const receipt = await createPublicClient({ chain: hedera, transport: http(RPC) }).waitForTransactionReceipt({ hash, timeout: 60_000 });
        if (receipt.status !== "success") throw new Error(`the self-transaction reverted (${hash})`);
        for (let i = 0; i < 12 && !s.complete; i++) {
          await new Promise((r) => setTimeout(r, 2500)); // the mirror node lags consensus by seconds
          s = await state(actor.address);
        }
        note = s.complete ? "completed now" : "sent, but the mirror node does not show a key yet: run --check again";
      } catch (e) {
        note = `could not send: ${(e as Error).message.split("\n")[0]}`; // viem's message names no key
      }
    }
  }
  const label = s.id ? (s.complete ? "complete" : "HOLLOW") : "missing";
  // The simulated manufacturer is refused before any transaction exists, so it may stay hollow.
  if (!s.complete && actor.id !== "sim") bad++;
  console.log(`${actor.id.padEnd(9)}${(s.id ?? "-").padEnd(15)}${label.padEnd(11)}${(Number(s.balance) / 1e8).toFixed(2).padEnd(10)}${actor.address}${note ? `   <- ${note}` : ""}`);
}
if (bad) {
  console.error(`\n${bad} actor(s) are not complete. Fund the missing ones, then run this again.`);
  process.exit(1);
}
console.log("\nEvery actor that moves money is complete.");
