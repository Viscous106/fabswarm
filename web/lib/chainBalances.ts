// Balances read from the chain itself (#16): in chain mode the local ledger is empty, so /flow asks the node, through this
// server's own PCBX_CHAIN_RPC_URL, for the native balance of every party in the money flow and of the escrow contract.
// Server-only: the RPC URL can carry an API key, so it never reaches a page, a log line or an error message.
//
// Units: eth_getBalance answers in the chain's RPC units (wei on anvil, weibars on Hedera). They are converted to the same
// port units the API uses (tinybars), with the same rule as every service (@fabswarm/adapter-evm checkUnitsForChain), using the
// units the API itself reports in /health. A balance that is not a whole number of port units (anvil gas costs in plain wei)
// is rounded down and marked inexact, never silently.
import { checkUnitsForChain, unitsByName } from "@fabswarm/adapter-evm";
import { createPublicClient, http, type PublicClient } from "viem";
import type { ChainInfo } from "./api.ts";

export interface ChainBalance {
  address: string;
  balance: number; // port units (tinybars), rounded down
  exact: boolean;
}
export type ChainBalances = (addresses: string[], chain: ChainInfo) => Promise<{ balances: ChainBalance[]; block: number }>;

export class ChainBalanceError extends Error {}

export function chainBalancesFrom(o: { client: Pick<PublicClient, "getBalance" | "getBlockNumber">; envUnits?: string | undefined }): ChainBalances {
  return async (addresses, chain) => {
    const name = chain.units ?? o.envUnits;
    const named = name ? unitsByName(name) : undefined;
    if (name && !named) throw new ChainBalanceError(`unknown chain units "${name}"`);
    let units;
    try {
      units = checkUnitsForChain(chain.chainId, named);
    } catch (e) {
      throw new ChainBalanceError((e as Error).message);
    }
    const block = await o.client.getBlockNumber();
    const unique = [...new Set(addresses.map((a) => a.toLowerCase()))].filter((a) => /^0x[0-9a-f]{40}$/.test(a));
    const balances = await Promise.all(
      unique.map(async (address) => {
        const raw = await o.client.getBalance({ address: address as `0x${string}`, blockNumber: block });
        const whole = raw / units.rpcPerUnit;
        if (whole > BigInt(Number.MAX_SAFE_INTEGER)) throw new ChainBalanceError(`the balance of ${address} is too large to show`);
        return { address, balance: Number(whole), exact: raw % units.rpcPerUnit === 0n };
      }),
    );
    return { balances, block: Number(block) };
  };
}

// The production reader, or null when this server has no RPC URL (then /flow keeps pointing at the chain instead).
export function chainBalancesFromEnv(env: Record<string, string | undefined>): ChainBalances | null {
  const url = env.PCBX_CHAIN_RPC_URL?.trim();
  if (!url) return null;
  const client = createPublicClient({ transport: http(url, { timeout: 8000 }) });
  const read = chainBalancesFrom({ client, envUnits: env.PCBX_CHAIN_UNITS });
  // Errors from the node can echo the request URL: keep only a generic message.
  return async (addresses, chain) => {
    try {
      return await read(addresses, chain);
    } catch (e) {
      throw e instanceof ChainBalanceError ? e : new ChainBalanceError("the chain node did not answer the balance query");
    }
  };
}
