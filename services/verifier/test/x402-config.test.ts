// x402 mode of the verifier: the guards that stop a misconfiguration from taking money it cannot honour. The payment flow
// itself (402, signature, facilitator, settlement) is the adapter's and is exercised against the real facilitator in the
// live run (docs/LIVE-INTEGRATION.md), not mocked here.
import { MemoryX402Claims } from "@fabswarm/adapter-x402";
import { LedgerVerifier } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { describe, expect, test } from "vitest";
import { createVerifierApp, X402_HANDLER_BUDGET_SECONDS, type VerifierDeps, type VerifierX402 } from "../src/app.ts";

// The facilitator is never called: these tests only build the app.
const x402 = (over: Partial<VerifierX402> = {}): VerifierX402 => ({
  facilitator: {} as VerifierX402["facilitator"], network: "hedera:testnet", assetId: "0.0.0", claims: new MemoryX402Claims(), ...over,
});
const base = (): Omit<VerifierDeps, "x402" | "paymentVerifier" | "claims"> => ({
  board: {} as never, registry: {} as never, files: {} as never, address: "0x00000000000000000000000000000000000000aa", name: "verifier.fabswarm.eth",
  image: "img", runPipeline: async () => { throw new Error("not used"); }, now: () => 1000,
});

describe("createVerifierApp payment modes", () => {
  test("exactly one of x402 and (paymentVerifier + claims)", () => {
    expect(() => createVerifierApp({ ...base() })).toThrow(/exactly one of x402, gate, or paymentVerifier together with claims/);
    expect(() => createVerifierApp({ ...base(), x402: x402(), claims: new MemoryClaims() })).toThrow(/exactly one of/);
    expect(() => createVerifierApp({ ...base(), paymentVerifier: new LedgerVerifier("http://x"), claims: new MemoryClaims() })).not.toThrow();
    expect(() => createVerifierApp({ ...base(), x402: x402() })).not.toThrow();
    // an adapter's own gate (x402 on Tachi) is the third mode, and excludes the other two
    expect(() => createVerifierApp({ ...base(), gate: { middleware: () => async (_c: unknown, next: () => Promise<void>) => next(), refOf: () => null } as never })).not.toThrow();
    expect(() => createVerifierApp({ ...base(), gate: { middleware: () => async (_c: unknown, next: () => Promise<void>) => next(), refOf: () => null } as never, x402: x402() })).toThrow(/exactly one of/);
    expect(() => createVerifierApp({ ...base(), gate: { middleware: () => async (_c: unknown, next: () => Promise<void>) => next(), refOf: () => null } as never, claims: new MemoryClaims() })).toThrow(/exactly one of/);
  });

  test("a pipeline timeout that does not fit the payment window is refused at start, not discovered when a payment expires", () => {
    expect(() => createVerifierApp({ ...base(), x402: x402(), timeoutMs: 180_000 })).toThrow(/does not fit the x402 handler budget/);
    expect(() => createVerifierApp({ ...base(), x402: x402({ handlerBudgetSeconds: 30 }), timeoutMs: 45_000 })).toThrow(/does not fit/);
    expect(() => createVerifierApp({ ...base(), x402: x402(), timeoutMs: (X402_HANDLER_BUDGET_SECONDS - 10) * 1000 })).not.toThrow();
  });

  test("the ledger mode keeps its long timeout", () => {
    expect(() => createVerifierApp({ ...base(), paymentVerifier: new LedgerVerifier("http://x"), claims: new MemoryClaims(), timeoutMs: 180_000 })).not.toThrow();
  });
});

