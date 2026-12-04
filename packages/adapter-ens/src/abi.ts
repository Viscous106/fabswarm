// The few ENSv2 items the registry reads, copied from the verified sources on Sourcify (Sepolia, 2 Dec 2026):
// UniversalResolverV2 (behind the proxy at 0xeEeE...EeEe) and PermissionedResolver (impl 0x115e...2b2c).
import { parseAbi } from "viem";

export const SEPOLIA_UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe" as const;

// ENSIP-11 coin type of Hedera testnet (EVM chain id 296): 0x80000000 | 296. The resolver stores it as a 20-byte address.
export const COIN_TYPE_HEDERA_TESTNET = 2147483944n;
export const COIN_TYPE_ETH = 60n;

export const universalResolverAbi = parseAbi([
  "function findResolver(bytes name) view returns (address resolver, bytes32 node, uint256 offset)",
]);

export const permissionedResolverAbi = parseAbi([
  "function getRecordId(bytes32 node) view returns (uint256)",
  "event TextUpdated(uint256 indexed recordId, string indexed keyHash, string key, string value)",
]);
