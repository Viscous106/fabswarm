// Everything the registry needs from the chain, behind a small interface so the registry's logic is tested without a
// network. `viemReader` is the real one: it reads Sepolia (or any chain with ENSv2) over JSON-RPC.
import { type Address as ViemAddress, getAddress, namehash, type PublicClient, toHex } from "viem";
import { packetToBytes } from "viem/ens";
import { permissionedResolverAbi, SEPOLIA_UNIVERSAL_RESOLVER, universalResolverAbi } from "./abi.ts";

export interface TextLog {
  block: number;
  logIndex: number;
  value: string;
}

export interface EnsReader {
  text(name: string, key: string): Promise<string | null>; // through the Universal Resolver: what any ENS client sees
  address(name: string, coinType: bigint): Promise<`0x${string}` | null>;
  // Which resolver answers for the name and which of its records holds the name's data (resolver null: none).
  record(name: string): Promise<{ resolver: `0x${string}`; recordId: bigint } | null>;
  textLogs(resolver: `0x${string}`, recordId: bigint, key: string, fromBlock: bigint): Promise<TextLog[]>;
}

export interface ViemReaderOptions {
  client: PublicClient;
  universalResolver?: `0x${string}`;
  maxLogRange?: bigint; // public RPCs cap eth_getLogs ranges (publicnode: 50,000 blocks)
}

export function viemReader(o: ViemReaderOptions): EnsReader {
  const ur = o.universalResolver ?? SEPOLIA_UNIVERSAL_RESOLVER;
  const step = o.maxLogRange ?? 50_000n;
  const c = o.client;
  return {
    async text(name, key) {
      const v = await c.getEnsText({ name, key, universalResolverAddress: ur });
      return v === null || v === "" ? null : v;
    },
    async address(name, coinType) {
      const v = await c.getEnsAddress({ name, coinType, universalResolverAddress: ur });
      return v ? (getAddress(v) as `0x${string}`) : null;
    },
    async record(name) {
      const [resolver] = await c.readContract({ address: ur, abi: universalResolverAbi, functionName: "findResolver", args: [toHex(packetToBytes(name))] });
      if (/^0x0{40}$/i.test(resolver)) return null;
      const read = (node: `0x${string}`) => c.readContract({ address: resolver, abi: permissionedResolverAbi, functionName: "getRecordId", args: [node] });
      // A name with no record of its own reads the resolver's default record (node 0x00...00).
      let recordId = await read(namehash(name));
      if (recordId === 0n) recordId = await read(`0x${"0".repeat(64)}`);
      return { resolver: getAddress(resolver) as ViemAddress, recordId };
    },
    async textLogs(resolver, recordId, key, fromBlock) {
      const head = await c.getBlockNumber();
      const out: TextLog[] = [];
      const event = permissionedResolverAbi[1];
      for (let from = fromBlock; from <= head; from += step) {
        const to = from + step - 1n < head ? from + step - 1n : head;
        const logs = await c.getLogs({ address: resolver, event, args: { recordId, keyHash: key }, fromBlock: from, toBlock: to, strict: true });
        for (const l of logs) {
          if (l.args.key !== key) continue; // the indexed hash matched; the plain key must too
          out.push({ block: Number(l.blockNumber), logIndex: Number(l.logIndex), value: l.args.value });
        }
      }
      return out;
    },
  };
}
