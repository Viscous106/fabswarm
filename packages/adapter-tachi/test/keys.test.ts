import { schnorr } from "@noble/curves/secp256k1";
import { evmAddressFromPubKey } from "@tachibtc/tachi-sdk-ts";
import { describe, expect, test } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { evenYKey, generateTachiKey, isEvenY, tachiAccount, TachiKeyError } from "../src/keys.ts";

// Find a key with an odd y deterministically (about half of all keys).
function oddKey(): `0x${string}` {
  for (let i = 1; ; i++) {
    const k = `0x${i.toString(16).padStart(64, "0")}` as const;
    if (!isEvenY(k)) return k;
  }
}

describe("Tachi keys", () => {
  test("an odd-y key gets a different msg.sender on Tachi than its usual EVM address: the trap these keys avoid", () => {
    const k = oddKey();
    const tachiSender = evmAddressFromPubKey(schnorr.getPublicKey(k.slice(2))).toLowerCase();
    expect(tachiSender).not.toBe(privateKeyToAccount(k).address.toLowerCase());
    expect(() => tachiAccount(k)).toThrow(TachiKeyError);
  });

  test("evenYKey keeps the x-only key and makes the two addresses agree", () => {
    const k = oddKey();
    const e = evenYKey(k);
    expect(isEvenY(e)).toBe(true);
    expect(Buffer.from(schnorr.getPublicKey(e.slice(2))).toString("hex")).toBe(Buffer.from(schnorr.getPublicKey(k.slice(2))).toString("hex"));
    expect(tachiAccount(e).address).toBe(privateKeyToAccount(e).address.toLowerCase());
    expect(evenYKey(e)).toBe(e); // idempotent
  });

  test("generated keys are even-y and their Schnorr signatures verify against the x-only key", () => {
    for (let i = 0; i < 20; i++) {
      const a = tachiAccount(generateTachiKey());
      const digest = new Uint8Array(32).fill(i);
      expect(schnorr.verify(a.signSchnorr(digest), digest, a.xOnly)).toBe(true);
      expect(a.pubKeyHex).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test("malformed keys are refused without echoing them", () => {
    for (const bad of ["0x1234", "0x" + "00".repeat(32), "0x" + "ff".repeat(32), "nothex"]) {
      try {
        tachiAccount(bad);
        throw new Error("accepted");
      } catch (e) {
        expect(e).toBeInstanceOf(TachiKeyError);
        expect(String((e as Error).message)).not.toContain(bad.slice(2, 10) || "x");
      }
    }
  });
});
