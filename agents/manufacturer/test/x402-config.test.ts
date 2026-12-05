// x402 mode of the manufacturer: exactly one payment mode, so a misconfiguration cannot start a print that nobody paid for.
// The payment flow itself (settle first, then print) is the adapter's (settleFirst tests) and the live run's.
import { MemoryX402Claims } from "@fabswarm/adapter-x402";
import { LedgerVerifier } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { describe, expect, test } from "vitest";
import { createManufacturer, type ManufacturerDeps, type ManufacturerX402 } from "../src/app.ts";

const x402: ManufacturerX402 = { facilitator: {} as ManufacturerX402["facilitator"], network: "hedera:testnet", assetId: "0.0.0", claims: new MemoryX402Claims() };
const base = (): Omit<ManufacturerDeps, "x402" | "paymentVerifier" | "claims"> => ({
  board: {} as never, registry: {} as never, files: {} as never, runPipeline: async () => { throw new Error("not used"); }, image: "img", sleep: async () => {},
});
const cfg = { name: "mill.fabswarm.eth", address: "0x00000000000000000000000000000000000000aa" as const, cheat: 1, simulate: true, printSeconds: 0 };

describe("createManufacturer payment modes", () => {
  test("exactly one of x402 and (paymentVerifier + claims)", () => {
    expect(() => createManufacturer(cfg, { ...base() })).toThrow(/exactly one of x402, gate, or paymentVerifier together with claims/);
    expect(() => createManufacturer(cfg, { ...base(), x402, claims: new MemoryClaims() })).toThrow(/exactly one of/);
    expect(() => createManufacturer(cfg, { ...base(), paymentVerifier: new LedgerVerifier("http://x"), claims: new MemoryClaims() })).not.toThrow();
    expect(() => createManufacturer(cfg, { ...base(), x402 })).not.toThrow();
    // an adapter's own gate (x402 on Tachi) is the third mode, and excludes the other two
    expect(() => createManufacturer(cfg, { ...base(), gate: { middleware: () => async (_c: unknown, next: () => Promise<void>) => next(), refOf: () => null } as never })).not.toThrow();
    expect(() => createManufacturer(cfg, { ...base(), gate: { middleware: () => async (_c: unknown, next: () => Promise<void>) => next(), refOf: () => null } as never, x402 })).toThrow(/exactly one of/);
    expect(() => createManufacturer(cfg, { ...base(), gate: { middleware: () => async (_c: unknown, next: () => Promise<void>) => next(), refOf: () => null } as never, claims: new MemoryClaims() })).toThrow(/exactly one of/);
  });
});
