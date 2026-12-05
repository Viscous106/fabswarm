// The settings the /kit page tells people to give their agent. In chain mode (the live market) the kit needs the chain's settings as well as the API URL,
// or it would run in the old local mode and be refused by the API. A keyed RPC URL must never be printed on a public page.
import { describe, expect, it } from "vitest";
import { kitEnv, PUBLIC_RPC_URLS } from "../lib/kitEnv.ts";

const API = "https://tunnel.example.test";
const CHAIN = {
  PCBX_CHAIN_RPC_URL: "https://testnet.hashio.io/api",
  PCBX_JOBBOARD_ADDRESS: "0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d",
  PCBX_CHAIN_UNITS: "hedera",
  PCBX_CHAIN_START_BLOCK: "43872549",
};

describe("kitEnv", () => {
  it("in chain mode lists the API URL, the chain settings and the agent key placeholder, in that order", () => {
    expect(kitEnv(CHAIN, API)).toEqual([
      ["PCBX_API_URL", API],
      ["PCBX_CHAIN_RPC_URL", "https://testnet.hashio.io/api"],
      ["PCBX_JOBBOARD_ADDRESS", "0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d"],
      ["PCBX_CHAIN_UNITS", "hedera"],
      ["PCBX_CHAIN_START_BLOCK", "43872549"],
      ["PCBX_AGENT_KEY", "<your-agent-key>"],
    ]);
  });
  it("without a chain it is the API URL and the key, as before", () => {
    expect(kitEnv({}, API)).toEqual([["PCBX_API_URL", API], ["PCBX_AGENT_KEY", "<your-agent-key>"]]);
    expect(kitEnv({ PCBX_CHAIN_RPC_URL: CHAIN.PCBX_CHAIN_RPC_URL }, API).map(([k]) => k)).toEqual(["PCBX_API_URL", "PCBX_AGENT_KEY"]); // an RPC URL alone is not chain mode
  });
  it("never prints an RPC URL that carries a key: it becomes a placeholder", () => {
    for (const keyed of ["https://rpc.example/v2/SECRETKEY123", "https://rpc.example/?apikey=SECRETKEY123", "https://user:pw@rpc.example/api"]) {
      const out = kitEnv({ ...CHAIN, PCBX_CHAIN_RPC_URL: keyed }, API);
      expect(JSON.stringify(out)).not.toContain("SECRETKEY123");
      expect(JSON.stringify(out)).not.toContain("user:pw");
      expect(out.find(([k]) => k === "PCBX_CHAIN_RPC_URL")![1]).toBe("<your-rpc-url>");
    }
  });
  it("the public endpoints that may be printed are an explicit list, and the live one is on it", () => {
    expect(PUBLIC_RPC_URLS).toContain("https://testnet.hashio.io/api");
  });
  it("the start block must be digits (nothing else is printed into a command)", () => {
    const out = kitEnv({ ...CHAIN, PCBX_CHAIN_START_BLOCK: "1; rm -rf /" }, API);
    expect(out.map(([k]) => k)).not.toContain("PCBX_CHAIN_START_BLOCK");
  });
  it("only a plain 0x address and a short word are printed for the contract and units", () => {
    const out = kitEnv({ ...CHAIN, PCBX_JOBBOARD_ADDRESS: "0x1; evil", PCBX_CHAIN_UNITS: "x y" }, API).map(([k]) => k);
    expect(out).not.toContain("PCBX_JOBBOARD_ADDRESS");
    expect(out).not.toContain("PCBX_CHAIN_UNITS");
  });
});
