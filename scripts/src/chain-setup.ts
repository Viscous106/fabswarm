// `make demo-chain` step 1: on a LOCAL anvil, deploy the JobBoard with the verifier actor's address and fund every actor
// from anvil's first dev account (there is no faucet in chain mode). Prints the two values the stack needs, one per line:
//   PCBX_JOBBOARD_ADDRESS=0x...
//   PCBX_CHAIN_START_BLOCK=<deployment block>
// It refuses any chain but 31337: it signs with anvil's public dev key.
// Env: PCBX_CHAIN_RPC_URL (required), PCBX_ENV_FILE (.env.local: the actors' keys), PCBX_CHAIN_UNITS (scaled|native, default scaled:
// one port unit is 10^10 wei on the wire and in the contract, so amounts are tinybar-sized and the website's HBAR amounts read
// right; the balances are anvil ETH. `hedera` units do not work on anvil: it cannot split weibars from tinybars).
import { readFileSync } from "node:fs";
import { unitsByName, type Units } from "@fabswarm/adapter-evm";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, testClients } from "@fabswarm/adapter-evm/testing";
import type { Address } from "@fabswarm/core";
import { privateKeyToAccount } from "viem/accounts";
import { parseActors, parseEnv, type Actor, type ActorId } from "./keys.ts";

// Start balances in port units: the client pays bounties and prints, the designers pay verifier fees, and everybody
// pays gas (the verifier and the manufacturers hold gas money only).
export const FUNDING: Record<ActorId, number> = {
  client: 10_000_000_000, d1: 200_000_000, d2: 200_000_000, d3: 200_000_000, verifier: 100_000_000, mill: 100_000_000, sim: 100_000_000,
};

export interface ChainSetupOptions {
  rpcUrl: string;
  actors: Actor[];
  units: Units;
  log?: (line: string) => void;
}

export async function chainSetup(o: ChainSetupOptions): Promise<{ contract: Address; startBlock: bigint; chainId: number }> {
  const log = o.log ?? console.log;
  const c = testClients(o.rpcUrl);
  const chainId = await c.public.getChainId().catch(() => {
    throw new Error("the node did not answer eth_chainId (is anvil running?)");
  });
  if (chainId !== ANVIL_CHAIN_ID) throw new Error(`refusing to run on chain ${chainId}: this signs with anvil's public dev key and only runs on a local anvil (chain ${ANVIL_CHAIN_ID})`);
  const owner = privateKeyToAccount(ANVIL_KEYS[0]!);
  const verifier = o.actors.find((a) => a.id === "verifier");
  if (!verifier) throw new Error("no verifier actor in the keys file");

  const deployed = await deployJobBoard({ rpcUrl: o.rpcUrl, deployer: owner, verifier: verifier.address as Address });
  log(`deployed the JobBoard at ${deployed.address} (block ${deployed.blockNumber}), verifier ${verifier.address}`);

  for (const a of o.actors) {
    const want = BigInt(FUNDING[a.id]) * o.units.rpcPerUnit;
    const have = await c.public.getBalance({ address: a.address as Address });
    if (have >= want) continue;
    const hash = await c.wallet.sendTransaction({ account: owner, chain: c.wallet.chain, to: a.address as Address, value: want - have });
    await c.public.waitForTransactionReceipt({ hash, pollingInterval: 200 });
    log(`funded ${a.id.padEnd(8)} ${a.address} with ${FUNDING[a.id]} port units`);
  }
  return { contract: deployed.address, startBlock: deployed.blockNumber, chainId };
}

if (import.meta.main) {
  const envFile = process.env.PCBX_ENV_FILE ?? ".env.local";
  const rpcUrl = process.env.PCBX_CHAIN_RPC_URL?.trim();
  if (!rpcUrl) {
    console.error("PCBX_CHAIN_RPC_URL is required (the local anvil's URL)");
    process.exit(1);
  }
  const units = unitsByName(process.env.PCBX_CHAIN_UNITS?.trim() || "scaled");
  if (!units || units.rpcPerUnit !== units.contractPerUnit) {
    console.error("PCBX_CHAIN_UNITS must be scaled or native on a local anvil (hedera units need Hedera's weibar/tinybar split)");
    process.exit(1);
  }
  try {
    const env = { ...parseEnv(readFileSync(envFile, "utf8")), ...(process.env as Record<string, string>) };
    const actors = parseActors(env, env.PCBX_ROOT_NAME ?? "fabswarm.eth");
    // progress goes to stderr so stdout carries only the two assignments the shell script reads
    const r = await chainSetup({ rpcUrl, actors, units, log: (l) => console.error(l) });
    console.log(`PCBX_JOBBOARD_ADDRESS=${r.contract}`);
    console.log(`PCBX_CHAIN_START_BLOCK=${r.startBlock}`);
    process.exit(0); // the RPC client keeps sockets open for a while; the shell script is waiting for us
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
