import { describe, expect, test } from "vitest";
import { HEDERA_CHAIN_IDS, LOCAL_DEV_CHAIN_IDS, HEDERA_UNITS, NATIVE_UNITS, SCALED_UNITS, UnitsMismatchError, checkUnitsForChain, fromContractValue, fromRpcValue, toContractValue, toRpcValue, unitsByName, unitsFor } from "../src/units.ts";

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

  test("scaled units: 10^10 wei per unit on the wire AND inside the contract (what anvil needs to show tinybar-sized amounts)", () => {
    expect(SCALED_UNITS).toEqual({ rpcPerUnit: 10n ** 10n, contractPerUnit: 10n ** 10n });
    expect(toRpcValue(3, SCALED_UNITS)).toBe(3n * 10n ** 10n);
    expect(toContractValue(3, SCALED_UNITS)).toBe(3n * 10n ** 10n);
    // a 3 HBAR bounty (3e8 tinybars) is 3e18 wei inside the contract: with Hedera's split (1 inside) it would not fit a safe integer
    expect(fromContractValue(3n * 10n ** 18n, SCALED_UNITS)).toBe(300_000_000);
    expect(() => fromContractValue(3n * 10n ** 18n, HEDERA_UNITS)).toThrow(/safe integer/);
  });

  test("unitsByName: native, hedera and scaled; anything else is undefined", () => {
    expect(unitsByName("native")).toBe(NATIVE_UNITS);
    expect(unitsByName("hedera")).toBe(HEDERA_UNITS);
    expect(unitsByName("scaled")).toBe(SCALED_UNITS);
    expect(unitsByName("gwei")).toBeUndefined();
    expect(unitsByName("")).toBeUndefined();
  });

  describe("checkUnitsForChain: the units named in the environment must fit the chain (one rule for the services and the API)", () => {
    const hederaIds = [295, 296, 297, 298];
    const thrown = (f: () => unknown): unknown => { try { f(); } catch (e) { return e; } return undefined; };
    test("Hedera chain ids accept hedera units and refuse native and scaled, naming PCBX_CHAIN_UNITS and the chain id", () => {
      for (const id of hederaIds) {
        expect(checkUnitsForChain(id, HEDERA_UNITS)).toBe(HEDERA_UNITS);
        expect(checkUnitsForChain(id)).toBe(HEDERA_UNITS); // no explicit units: the default
        for (const bad of [NATIVE_UNITS, SCALED_UNITS]) {
          const err = thrown(() => checkUnitsForChain(id, bad));
          expect(err, `${id}`).toBeInstanceOf(UnitsMismatchError);
          expect((err as Error).message).toContain("PCBX_CHAIN_UNITS");
          expect((err as Error).message).toContain(String(id));
          expect((err as Error).message).toMatch(/hedera/);
        }
      }
    });
    test("local dev chains (31337) accept native and scaled and refuse hedera, naming PCBX_CHAIN_UNITS and the chain id", () => {
      expect(checkUnitsForChain(31337, NATIVE_UNITS)).toBe(NATIVE_UNITS);
      expect(checkUnitsForChain(31337, SCALED_UNITS)).toBe(SCALED_UNITS);
      expect(checkUnitsForChain(31337)).toEqual(NATIVE_UNITS);
      const err = thrown(() => checkUnitsForChain(31337, HEDERA_UNITS));
      expect(err).toBeInstanceOf(UnitsMismatchError);
      expect((err as Error).message).toContain("PCBX_CHAIN_UNITS");
      expect((err as Error).message).toContain("31337");
    });
    test("any other chain takes whatever units it is told, and still must be told", () => {
      for (const u of [NATIVE_UNITS, SCALED_UNITS, HEDERA_UNITS]) expect(checkUnitsForChain(1, u)).toBe(u);
      expect(() => checkUnitsForChain(1)).toThrow(/units/);
    });
  });
});

describe("LOCAL_DEV_CHAIN_IDS: the one list of local dev chains (units.ts and the API's chain mode share it)", () => {
  test("anvil's 31337 is in it, no Hedera chain is, and every entry takes the dev-chain unit rules", () => {
    expect(LOCAL_DEV_CHAIN_IDS).toContain(31337);
    for (const id of LOCAL_DEV_CHAIN_IDS) {
      expect(HEDERA_CHAIN_IDS).not.toContain(id);
      expect(checkUnitsForChain(id)).toEqual(NATIVE_UNITS);
      expect(() => checkUnitsForChain(id, HEDERA_UNITS)).toThrow(UnitsMismatchError);
    }
  });
});
