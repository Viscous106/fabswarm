// chainModeFromEnv: the one rule every service uses to choose between the phase-1 HTTP adapters and the chain.
import { describe, expect, test } from "vitest";
import { ChainConfigError, chainModeFromEnv } from "../src/fromEnv.ts";

const RPC = "http://127.0.0.1:8545";
const ADDR = "0x5FbDB2315678afecb367f032d93F642f64180aa3";

describe("chainModeFromEnv", () => {
  test("neither variable set: phase 1 (false)", () => {
    expect(chainModeFromEnv({})).toBe(false);
    expect(chainModeFromEnv({ PCBX_CHAIN_RPC_URL: "", PCBX_JOBBOARD_ADDRESS: "  " })).toBe(false);
  });

  test("both set: chain mode (true)", () => {
    expect(chainModeFromEnv({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR })).toBe(true);
  });

  test("only the RPC URL: refused, naming the missing contract variable (never a silent fall back to phase 1)", () => {
    expect(() => chainModeFromEnv({ PCBX_CHAIN_RPC_URL: RPC })).toThrow(ChainConfigError);
    expect(() => chainModeFromEnv({ PCBX_CHAIN_RPC_URL: RPC })).toThrow(/PCBX_JOBBOARD_ADDRESS.*is required/);
  });

  test("only the contract address: refused, naming the missing RPC variable", () => {
    expect(() => chainModeFromEnv({ PCBX_JOBBOARD_ADDRESS: ADDR })).toThrow(/PCBX_CHAIN_RPC_URL.*is required/);
  });

  test("the refusal never quotes the value of the variable that was set (the RPC URL may carry an API key)", () => {
    try {
      chainModeFromEnv({ PCBX_CHAIN_RPC_URL: "https://node.example/v1/SECRETKEY123" });
      throw new Error("did not throw");
    } catch (e) {
      expect((e as Error).message).not.toContain("SECRETKEY123");
    }
  });
});
