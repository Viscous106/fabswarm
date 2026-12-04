// RegistryPort over ENSv2. Values come through the Universal Resolver, exactly what any ENS client resolves. History
// and the "block" of a record come from the resolver's TextUpdated logs, so a quote's rateCardBlock is a Sepolia block
// number anyone can look up. No value is cached: a rate card changed on chain is what the next quote check sees.
import type { Address, RegistryPort } from "@fabswarm/core";
import { COIN_TYPE_ETH, COIN_TYPE_HEDERA_TESTNET } from "./abi.ts";
import { type Alias, mapKey, mapName, unmapNameList } from "./names.ts";
import type { EnsReader } from "./reader.ts";

export interface EnsRegistryOptions {
  reader: EnsReader;
  fromBlock: bigint; // the first block to search for history: the block our records were first written in
  alias?: Alias;
}

// Keys whose values are JSON lists of names (mapped back to the app's names when an alias is set).
const NAME_LIST_KEY = /\.(manufacturers|designers)$/;

export class EnsRegistry implements RegistryPort {
  private readonly o: EnsRegistryOptions;
  constructor(o: EnsRegistryOptions) {
    this.o = o;
  }

  async getText(name: string, key: string): Promise<string | null> {
    const v = await this.o.reader.text(mapName(name, this.o.alias), mapKey(key, this.o.alias));
    if (v === null) return null;
    return NAME_LIST_KEY.test(key) ? unmapNameList(v, this.o.alias) : v;
  }

  // The agent's EVM address: the Hedera testnet coin type first (what it is paid on), then ETH's.
  async getAddress(name: string): Promise<Address | null> {
    const n = mapName(name, this.o.alias);
    const a = (await this.o.reader.address(n, COIN_TYPE_HEDERA_TESTNET)) ?? (await this.o.reader.address(n, COIN_TYPE_ETH));
    return (a?.toLowerCase() as Address | undefined) ?? null;
  }

  async textHistory(name: string, key: string): Promise<{ block: number; value: string }[]> {
    const rec = await this.o.reader.record(mapName(name, this.o.alias));
    if (!rec) return [];
    const logs = await this.o.reader.textLogs(rec.resolver, rec.recordId, mapKey(key, this.o.alias), this.o.fromBlock);
    logs.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
    // Two writes in one block: the later one is the value from that block on, and the history keeps one row per block.
    const out: { block: number; value: string }[] = [];
    for (const l of logs) {
      const value = NAME_LIST_KEY.test(key) ? unmapNameList(l.value, this.o.alias) : l.value;
      if (out.at(-1)?.block === l.block) out[out.length - 1] = { block: l.block, value };
      else out.push({ block: l.block, value });
    }
    return out;
  }

  async currentBlock(name: string, key: string): Promise<number> {
    return (await this.textHistory(name, key)).at(-1)?.block ?? 0;
  }
}
