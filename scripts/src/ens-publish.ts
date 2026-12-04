// `pnpm ens:publish`: an agent changes one of its own ENS records, signed by its own key (the only key its resolver
// accepts). This is how a manufacturer publishes a new rate card: the old one stays in the history, and from the next
// block on every quote must name the new block.
//
//   pnpm ens:publish -- mill eth.fabswarm.pcb.ratecard @card.json            simulate (no gas, nothing sent)
//   pnpm ens:publish -- mill eth.fabswarm.pcb.ratecard @card.json --send     send, signed by PCBX_KEY_MILL
//
// The key may be given in the app's spelling (eth.fabswarm.*) or the ENS root's (eth.<root label>.*). Rate cards and rules are
// checked against core's schemas and written as canonical JSON, the bytes the quote check hashes.
// Env: PCBX_KEY_<AGENT>, PCBX_ENS_ROOT (fabswarm.eth), PCBX_ENS_RPC_URL.
import { readFileSync } from "node:fs";
import { DEFAULT_SEPOLIA_RPC, dns, mapKey, mapName, SEPOLIA, setupAbi, universalResolverAbi } from "@fabswarm/adapter-ens";
import { canonicalize, RateCard, Rules } from "@fabswarm/core";
import { createPublicClient, createWalletClient, encodeFunctionData, formatEther, http, type PublicClient, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { parseEnv } from "./keys.ts";

type Hex = `0x${string}`;

export class PublishError extends Error {}

// The value to write: schema-checked and canonical for the records the quote check reads, as given otherwise.
export function prepareValue(key: string, raw: string): string {
  const k = key.replace(/^eth\.[a-z0-9-]+\./, "eth.*.");
  const schema = k === "eth.*.pcb.ratecard" ? RateCard : k === "eth.*.pcb.rules" ? Rules : null;
  if (!schema) return raw;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new PublishError(`${key} must be JSON`);
  }
  const r = schema.safeParse(json);
  if (!r.success) throw new PublishError(`${key} is not valid: ${r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  return canonicalize(r.data);
}

export interface PublishInput {
  client: PublicClient;
  agent: string; // mill, sim, ...
  from: Hex; // the agent's address
  root: string; // fabswarm.eth
  key: string;
  value: string;
}

// Finds the agent's resolver, builds the setText and simulates it from the agent's address.
export async function preparePublish(i: PublishInput): Promise<{ name: string; key: string; resolver: Hex; data: Hex; current: string | null }> {
  const alias = { fromRoot: "fabswarm.eth", toRoot: i.root, fromKeyPrefix: "eth.fabswarm.", toKeyPrefix: `eth.${i.root.split(".")[0]}.` };
  const name = mapName(`${i.agent}.fabswarm.eth`, alias);
  const key = mapKey(i.key, alias);
  const [resolver] = await i.client.readContract({ address: SEPOLIA.UniversalResolver, abi: universalResolverAbi, functionName: "findResolver", args: [dns(name)] });
  if (resolver === zeroAddress) throw new PublishError(`${name} has no resolver: run \`pnpm ens:setup -- --send\` first`);
  const current = await i.client.getEnsText({ name, key, universalResolverAddress: SEPOLIA.UniversalResolver }).catch(() => null);
  const data = encodeFunctionData({ abi: setupAbi.resolver, functionName: "setText", args: [dns(name), key, i.value] });
  try {
    await i.client.call({ account: i.from, to: resolver, data });
  } catch (e) {
    throw new PublishError(`${i.from} may not write ${key} on ${name}'s resolver (${(e as Error).message.split("\n")[0]}). Only the name's own key can.`);
  }
  return { name, key, resolver, data, current };
}

if (import.meta.main) {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const sendIt = args.includes("--send");
  const [agent, key, rawArg] = args.filter((a) => a !== "--send");
  const envFile = process.env.PCBX_ENV_FILE ?? ".env.local";
  let env: Record<string, string | undefined> = { ...process.env };
  try {
    env = { ...parseEnv(readFileSync(envFile, "utf8")), ...process.env };
  } catch {
    // keys may come from the environment alone
  }
  try {
    if (!agent || !key || rawArg === undefined) throw new PublishError("usage: pnpm ens:publish -- <agent> <key> <value | @file> [--send]");
    const pk = env[`PCBX_KEY_${agent.toUpperCase()}`];
    if (!pk || !/^0x[0-9a-fA-F]{64}$/.test(pk)) throw new PublishError(`PCBX_KEY_${agent.toUpperCase()} is missing: only ${agent}'s own key can change its records`);
    const account = privateKeyToAccount(pk as Hex);
    const raw = rawArg.startsWith("@") ? readFileSync(rawArg.slice(1), "utf8") : rawArg;
    const value = prepareValue(key, raw.trim());
    const rpc = env.PCBX_ENS_RPC_URL ?? DEFAULT_SEPOLIA_RPC;
    const client = createPublicClient({ chain: sepolia, transport: http(rpc) });
    const p = await preparePublish({ client: client as never, agent, from: account.address, root: (env.PCBX_ENS_ROOT ?? "fabswarm.eth").toLowerCase(), key, value });
    console.log(`${p.name} ${p.key} on resolver ${p.resolver}`);
    console.log(p.current === value ? "unchanged: the new value equals the current one" : `simulated as ${account.address}: allowed`);
    if (!sendIt) {
      console.log("nothing sent; add --send to publish it");
    } else if (p.current !== value) {
      const balance = await client.getBalance({ address: account.address });
      if (balance === 0n) throw new PublishError(`${account.address} has no Sepolia ETH for gas: run \`pnpm ens:setup -- --send --fund-agents\` or send it a little`);
      const wallet = createWalletClient({ account, chain: sepolia, transport: http(rpc) });
      const hash = await wallet.sendTransaction({ to: p.resolver, data: p.data });
      const r = await client.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new PublishError(`transaction ${hash} reverted`);
      console.log(`published in Sepolia block ${r.blockNumber} (tx ${hash}); ${formatEther(balance)} ETH before gas. Quotes from now on must name block ${r.blockNumber}.`);
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}

