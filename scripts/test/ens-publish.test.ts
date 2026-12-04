import { describe, expect, test } from "vitest";
import { MILL_CARD, MILL_RULES } from "@fabswarm/core";
import { prepareValue, PublishError } from "../src/ens-publish.ts";
import { accountsWithCode, agentsFromEnv } from "../src/ens-setup.ts";

describe("prepareValue", () => {
  test("a rate card or rules are schema-checked and written as canonical JSON, in either key spelling", () => {
    const messy = JSON.stringify(MILL_CARD, null, 2);
    const v = prepareValue("eth.fabswarm.pcb.ratecard", messy);
    expect(v).not.toContain("\n");
    expect(JSON.parse(v)).toEqual(MILL_CARD);
    expect(prepareValue("eth.fabswarm.pcb.ratecard", messy)).toBe(v);
    expect(JSON.parse(prepareValue("eth.fabswarm.pcb.rules", JSON.stringify(MILL_RULES)))).toEqual(MILL_RULES);
  });
  test("an invalid card is refused before anything is signed", () => {
    expect(() => prepareValue("eth.fabswarm.pcb.ratecard", "{\"v\":2}")).toThrow(PublishError);
    expect(() => prepareValue("eth.fabswarm.pcb.ratecard", "not json")).toThrow(/must be JSON/);
    expect(() => prepareValue("eth.fabswarm.pcb.rules", JSON.stringify({ ...MILL_RULES, minTrack: -1 }))).toThrow(/minTrack/);
  });
  test("other records are written as given", () => {
    expect(prepareValue("description", "a desktop mill")).toBe("a desktop mill");
  });
});

describe("accountsWithCode (ENS names are ERC-1155: an account with code cannot receive one)", () => {
  test("a plain account passes; a contract or an EIP-7702 delegation is named", async () => {
    const codes: Record<string, string> = { "0x00000000000000000000000000000000000000a1": "0x", "0x00000000000000000000000000000000000000a2": "0x6080", "0x00000000000000000000000000000000000000a3": "0xef0100ff0bdcd00357eacf612ddc449aa590b90215a013" };
    const client = { getCode: async ({ address }: { address: string }) => (codes[address] === "0x" ? undefined : codes[address]) as `0x${string}` | undefined };
    const out = await accountsWithCode(client, Object.keys(codes).map((a, i) => ({ who: `acct${i}`, address: a as `0x${string}` })));
    expect(out).toEqual(["acct1 0x00000000000000000000000000000000000000a2 has code", "acct2 0x00000000000000000000000000000000000000a3 has code (an EIP-7702 delegation)"]);
  });
});

describe("agentsFromEnv: the payee's Hedera account (x402 pays an account id)", () => {
  const KEY = `0x${"11".repeat(32)}`;
  test("PCBX_HEDERA_ACCOUNT_<PAYEE> is carried on the agent, and absent otherwise", () => {
    const agents = agentsFromEnv({ PCBX_KEY_MILL: KEY, PCBX_HEDERA_ACCOUNT_MILL: "0.0.11711136", PCBX_KEY_VERIFIER: KEY, PCBX_KEY_D1: KEY });
    expect(agents.find((a) => a.id === "mill")).toMatchObject({ payee: true, hederaAccount: "0.0.11711136" });
    expect(agents.find((a) => a.id === "verifier")!.hederaAccount).toBeUndefined();
    expect(agents.find((a) => a.id === "d1")!.hederaAccount).toBeUndefined();
  });

  test("a malformed id, or one on a designer, is refused", () => {
    expect(() => agentsFromEnv({ PCBX_KEY_MILL: KEY, PCBX_HEDERA_ACCOUNT_MILL: "0xabc" })).toThrow(/Hedera account id/);
    expect(() => agentsFromEnv({ PCBX_KEY_D1: KEY, PCBX_HEDERA_ACCOUNT_D1: "0.0.5" })).toThrow(/only the payees/);
  });
});

describe("agentsFromEnv: the addresses ENS publishes", () => {
  const KEY = `0x${"11".repeat(32)}`;
  test("a public address (another machine's agent) wins over a local key; neither means the agent is left out", () => {
    const yashMill = "0x00000000000000000000000000000000000000B7";
    const agents = agentsFromEnv({ PCBX_KEY_MILL: KEY, PCBX_ADDR_MILL: yashMill, PCBX_KEY_SIM: KEY });
    expect(agents.find((a) => a.id === "mill")).toEqual({ id: "mill", address: yashMill.toLowerCase(), payee: true });
    expect(agents.find((a) => a.id === "sim")?.address).toMatch(/^0x[0-9a-f]{40}$/);
    expect(agents.map((a) => a.id)).toEqual(["mill", "sim"]);
  });
  test("a malformed address is refused, never silently skipped", () => {
    expect(() => agentsFromEnv({ PCBX_ADDR_VERIFIER: "0x1234" })).toThrow(/PCBX_ADDR_VERIFIER/);
  });
});
