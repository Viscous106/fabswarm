// One switch for every program that reads the registry (kit, designers, manufacturers, verifier, website, scripts):
//   PCBX_REGISTRY=ens   read names, rules, rate cards and addresses from ENS on Sepolia, directly from the chain;
//   anything else       null, and the caller keeps the phase-1 API registry.
// With ens: PCBX_ENS_FROM_BLOCK (required: the block `pnpm ens:setup -- --send` printed), PCBX_ENS_ROOT (fabswarm.eth),
// PCBX_ENS_RPC_URL (a public Sepolia endpoint), PCBX_ROOT_NAME (the app's own root, pcbx.eth until the rename).
import type { RegistryPort } from "@pcbx/core";
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import { viemReader } from "./reader.ts";
import { EnsRegistry } from "./registry.ts";

export const DEFAULT_SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";

export class EnsConfigError extends Error {}

export function registryFromEnv(env: Record<string, string | undefined>, o: { fetch?: typeof fetch } = {}): RegistryPort | null {
  if ((env.PCBX_REGISTRY ?? "api") !== "ens") return null;
  const from = env.PCBX_ENS_FROM_BLOCK ?? "";
  if (!/^\d+$/.test(from)) throw new EnsConfigError("PCBX_REGISTRY=ens needs PCBX_ENS_FROM_BLOCK (the first block of our ENS records, printed by `pnpm ens:setup -- --send`)");
  const appRoot = (env.PCBX_ROOT_NAME ?? "pcbx.eth").toLowerCase();
  const ensRoot = (env.PCBX_ENS_ROOT ?? "fabswarm.eth").toLowerCase();
  const appPrefix = `eth.${appRoot.split(".")[0]}.`;
  const ensPrefix = `eth.${ensRoot.split(".")[0]}.`;
  const transport = http(env.PCBX_ENS_RPC_URL ?? DEFAULT_SEPOLIA_RPC, o.fetch ? { fetchFn: o.fetch } : {});
  const client = createPublicClient({ chain: sepolia, transport });
  return new EnsRegistry({
    reader: viemReader({ client: client as never }),
    fromBlock: BigInt(from),
    ...(appRoot === ensRoot ? {} : { alias: { fromRoot: appRoot, toRoot: ensRoot, fromKeyPrefix: appPrefix, toKeyPrefix: ensPrefix } }),
  });
}

// For logs and the website's stack page: where the registry is read from, without any secret.
export function describeRegistry(env: Record<string, string | undefined>): string {
  if ((env.PCBX_REGISTRY ?? "api") !== "ens") return "the market API (phase 1, local)";
  return `ENS on Sepolia: ${env.PCBX_ENS_ROOT ?? "fabswarm.eth"}, history from block ${env.PCBX_ENS_FROM_BLOCK ?? "?"}`;
}
