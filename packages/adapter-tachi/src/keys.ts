// Agent keys on Tachi.
//
// A Tachi account is a secp256k1 key used two ways: it signs Tachi transactions with BIP-340 Schnorr over its 32-byte
// x-only public key, and its EVM address (msg.sender, what JobBoardToken and AgentWallet see) is "the standard Ethereum
// address of the same key" computed FROM THAT X-ONLY KEY. An x-only key stands for the point with an EVEN y. So for a key
// whose public point has an odd y, Tachi's msg.sender is the address of the negated key, not the address every other
// tool (viem, MetaMask, our registry, ENS, an EIP-712 signature checked with ecrecover) gives the same key.
//
// We avoid the two-addresses trap instead of papering over it: Tachi keys must be even-y. `generateTachiKey` only makes
// such keys, and `tachiAccount` refuses an odd-y key with an error that says what to do. Then one key has one address
// everywhere, and the AgentWallet signature the agent makes with viem recovers to the same address Tachi uses.
import { schnorr, secp256k1 } from "@noble/curves/secp256k1";
import { evmAddressFromPubKey } from "@tachibtc/tachi-sdk-ts";
import { bytesToHex, hexToBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const N = secp256k1.CURVE.n;

export class TachiKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TachiKeyError";
  }
}

export interface TachiAccount {
  address: Hex; // lower-case EVM address: msg.sender on Tachi, and the same address viem derives from the key
  xOnly: Uint8Array; // 32-byte x-only public key: owns this account's VTXOs, signs its Tachi transactions
  pubKeyHex: string; // the x-only key as Tachi's RPC takes it (64 hex digits, no 0x)
  signSchnorr(digest: Uint8Array): Uint8Array; // BIP-340 signature over a 32-byte Tachi sighash
  key: Hex; // the private key; never logged, never put in an error
}

function keyBytes(key: string): Uint8Array {
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new TachiKeyError("a Tachi key must be 0x followed by 64 hex digits");
  const d = BigInt(key);
  if (d === 0n || d >= N) throw new TachiKeyError("not a valid secp256k1 private key");
  return hexToBytes(key as Hex);
}

// Is the key's public point's y even (compressed prefix 0x02)?
export function isEvenY(key: string): boolean {
  return secp256k1.getPublicKey(keyBytes(key), true)[0] === 0x02;
}

// The key with the same x-only public key and an even y: itself, or n - key. Used once, when a key is generated or
// migrated, never silently at run time (that would change which address the key controls).
export function evenYKey(key: string): Hex {
  const d = BigInt(`0x${bytesToHex(keyBytes(key)).slice(2)}`);
  return isEvenY(key) ? (key.toLowerCase() as Hex) : (`0x${(N - d).toString(16).padStart(64, "0")}` as Hex);
}

// A fresh random even-y key.
export function generateTachiKey(): Hex {
  return evenYKey(bytesToHex(secp256k1.utils.randomPrivateKey()));
}

export function tachiAccount(key: string): TachiAccount {
  const bytes = keyBytes(key);
  if (!isEvenY(key)) {
    throw new TachiKeyError(
      "this key's public point has an odd y, so Tachi would give it a different EVM address than every other tool: use an even-y key (generateTachiKey, or `pnpm tachi keys`)",
    );
  }
  const xOnly = schnorr.getPublicKey(bytes);
  const address = evmAddressFromPubKey(xOnly).toLowerCase() as Hex;
  // Belt and braces: the whole point of even-y keys is that these agree.
  if (address !== privateKeyToAccount(key as Hex).address.toLowerCase()) throw new TachiKeyError("internal: the Tachi and EVM addresses of an even-y key differ");
  return {
    address,
    xOnly,
    pubKeyHex: bytesToHex(xOnly).slice(2),
    signSchnorr: (digest) => schnorr.sign(digest, bytes),
    key: key.toLowerCase() as Hex,
  };
}
