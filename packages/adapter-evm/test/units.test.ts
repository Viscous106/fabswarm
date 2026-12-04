import { describe, expect, test } from "vitest";
import { HEDERA_UNITS, NATIVE_UNITS, fromContractValue, fromRpcValue, toContractValue, toRpcValue, unitsFor } from "../src/units.ts";

// The port speaks integer tinybars. On Hedera, JSON-RPC `value` is in weibars (1 tinybar = 10^10 weibar) while
// msg.value inside the contract is in tinybars; on a native EVM chain both are wei.
describe("bounty units at the chain boundary", () => {
  test("Hedera: a tinybar is 10^10 weibars on JSON-RPC and 1 tinybar inside the contract", () => {
    expect(HEDERA_UNITS).toEqual({ rpcPerUnit: 10_000_000_000n, contractPerUnit: 1n });
    expect(toRpcValue(300_000_000, HEDERA_UNITS)).toBe(3_000_000_000_000_000_000n); // 3 HBAR = parseEther("3")
    expect(fromContractValue(300_000_000n, HEDERA_UNITS)).toBe(300_000_000);
    expect(toContractValue(300_000_000, HEDERA_UNITS)).toBe(300_000_000n);
    expect(fromRpcValue(3_000_000_000_000_000_000n, HEDERA_UNITS)).toBe(300_000_000);
  });

  test("a native EVM chain: one port unit is one wei on both sides", () => {
    expect(NATIVE_UNITS).toEqual({ rpcPerUnit: 1n, contractPerUnit: 1n });
    expect(toRpcValue(12, NATIVE_UNITS)).toBe(12n);
    expect(fromContractValue(12n, NATIVE_UNITS)).toBe(12);
  });

  test("the default is chosen by chain id, and an unknown chain must say its units", () => {
    for (const id of [295, 296, 297, 298]) expect(unitsFor(id)).toEqual(HEDERA_UNITS);
    expect(unitsFor(31337)).toEqual(NATIVE_UNITS);
    expect(() => unitsFor(1)).toThrow(/units/);
    const custom = { rpcPerUnit: 10n ** 10n, contractPerUnit: 10n ** 10n };
    expect(unitsFor(31337, custom)).toBe(custom);
    expect(unitsFor(1, custom)).toBe(custom);
  });

  test("bad amounts and inexact or oversized chain values are refused, never rounded", () => {
    expect(() => toRpcValue(-1, HEDERA_UNITS)).toThrow();
    expect(() => toRpcValue(1.5, HEDERA_UNITS)).toThrow();
    expect(() => toRpcValue(Number.MAX_SAFE_INTEGER + 1, HEDERA_UNITS)).toThrow();
    expect(() => fromContractValue(15n, { rpcPerUnit: 10n, contractPerUnit: 10n })).toThrow(/exact/);
    expect(() => fromRpcValue(5n, HEDERA_UNITS)).toThrow(/exact/);
    expect(() => fromContractValue(BigInt(Number.MAX_SAFE_INTEGER) + 1n, HEDERA_UNITS)).toThrow();
    expect(() => unitsFor(31337, { rpcPerUnit: 0n, contractPerUnit: 1n })).toThrow();
  });
});
