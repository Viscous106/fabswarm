import { describe, expect, it } from "vitest";
import {
  buildNameBook, describeAddress, describeName, isSimulated, loadNameBook, lookupAddress, lookupName, parseNameList, type RegistryReader,
} from "../lib/names.ts";
import { CLIENT, D1, MILL, SIM, STRANGER, VERIFIER } from "./fixtures/addresses.ts";
import { NAME_RECORDS, REGISTRY_ADDRESS, REGISTRY_TEXT, ROOT } from "./fixtures/registry.ts";

describe("isSimulated: a name's agent-context that starts with SIMULATED", () => {
  it("detects the demo cheater's record", () => {
    expect(isSimulated("SIMULATED manufacturer (demo): publishes a cheaper rate card, then charges x1.4")).toBe(true);
  });
  it("ignores leading whitespace but not case or position", () => {
    expect(isSimulated("  SIMULATED thing")).toBe(true);
    expect(isSimulated("simulated thing")).toBe(false);
    expect(isSimulated("Honest manufacturer, not SIMULATED")).toBe(false);
  });
  it("is false when there is no record", () => {
    expect(isSimulated(null)).toBe(false);
    expect(isSimulated(undefined)).toBe(false);
    expect(isSimulated("")).toBe(false);
  });
});

describe("the address to name book", () => {
  const book = buildNameBook(NAME_RECORDS);

  it("resolves every listed address to its name, in any casing", () => {
    expect(lookupAddress(book, MILL)?.name).toBe("mill.pcbx.eth");
    expect(lookupAddress(book, SIM.toUpperCase().replace("0X", "0x"))?.name).toBe("sim.pcbx.eth");
    expect(lookupAddress(book, VERIFIER)?.role).toBe("verifier");
    expect(lookupAddress(book, D1)?.role).toBe("designer");
  });

  it("does not resolve an address nobody listed", () => {
    expect(lookupAddress(book, STRANGER)).toBeNull();
    expect(lookupAddress(book, CLIENT)).toBeNull();
    expect(lookupAddress(book, "escrow:job:1")).toBeNull();
  });

  it("looks a name up", () => {
    expect(lookupName(book, "mill.pcbx.eth")?.address).toBe(MILL);
    expect(lookupName(book, "nobody.pcbx.eth")).toBeNull();
  });

  it("describes a listed address by its name, flagging the SIMULATED one", () => {
    expect(describeAddress(book, MILL)).toMatchObject({ label: "mill.pcbx.eth", name: "mill.pcbx.eth", listed: true, simulated: false });
    expect(describeAddress(book, SIM)).toMatchObject({ label: "sim.pcbx.eth", listed: true, simulated: true });
  });

  it("shows an unknown address raw and marks it unlisted", () => {
    const p = describeAddress(book, STRANGER);
    expect(p).toMatchObject({ name: null, listed: false, simulated: false, address: STRANGER, kind: "address" });
    expect(p.label).toBe(STRANGER);
  });

  it("names the ledger's own accounts", () => {
    expect(describeAddress(book, "escrow:job:7")).toMatchObject({ kind: "escrow", label: "escrow, job 7", listed: true });
    expect(describeAddress(book, "faucet")).toMatchObject({ kind: "faucet", label: "faucet", listed: true });
  });

  it("describes a name that is not in the registry lists (a quote log carries a name)", () => {
    expect(describeName(book, "sim.pcbx.eth").simulated).toBe(true);
    const ghost = describeName(book, "ghost.pcbx.eth");
    expect(ghost).toMatchObject({ name: "ghost.pcbx.eth", listed: false, simulated: false });
  });

  it("ignores records without an address when indexing addresses", () => {
    const b = buildNameBook([{ name: "x.pcbx.eth", role: "designer", address: null, agentContext: null }]);
    expect(lookupName(b, "x.pcbx.eth")).not.toBeNull();
    expect(lookupAddress(b, MILL)).toBeNull();
  });
});

describe("parseNameList", () => {
  it("reads a JSON array of names", () => {
    expect(parseNameList('["a.pcbx.eth","b.pcbx.eth"]')).toEqual(["a.pcbx.eth", "b.pcbx.eth"]);
  });
  it("gives an empty list for anything else", () => {
    for (const bad of [null, "", "nope", "{}", '["a",1]', "42"]) expect(parseNameList(bad)).toEqual([]);
  });
  it("drops duplicates", () => {
    expect(parseNameList('["a","a","b"]')).toEqual(["a", "b"]);
  });
});

describe("loadNameBook: the registry lists plus each name's address and agent-context", () => {
  const reader = (calls: string[] = []): RegistryReader => ({
    async getText(name, key) {
      calls.push(`${name}|${key}`);
      return REGISTRY_TEXT[`${name}|${key}`] ?? null;
    },
    async getAddress(name) {
      calls.push(`${name}|addr`);
      return REGISTRY_ADDRESS[name] ?? null;
    },
  });

  it("builds the book from eth.pcbx.manufacturers, eth.pcbx.designers and the verifier name", async () => {
    const book = await loadNameBook(reader(), ROOT);
    expect(book.records.map((r) => `${r.role}:${r.name}`).sort()).toEqual([
      "designer:d1.pcbx.eth",
      "designer:d2.pcbx.eth",
      "designer:d3.pcbx.eth",
      "manufacturer:mill.pcbx.eth",
      "manufacturer:sim.pcbx.eth",
      "verifier:verifier.pcbx.eth",
    ]);
    expect(describeAddress(book, SIM).simulated).toBe(true);
    expect(describeAddress(book, VERIFIER).name).toBe("verifier.pcbx.eth");
  });

  it("keeps a listed name whose address is not set yet, with no address", async () => {
    const r = reader();
    const book = await loadNameBook({ ...r, getAddress: async () => null }, ROOT);
    expect(lookupName(book, "mill.pcbx.eth")?.address).toBeNull();
    expect(lookupAddress(book, MILL)).toBeNull();
  });

  it("asks the registry only for what it needs", async () => {
    const calls: string[] = [];
    await loadNameBook(reader(calls), ROOT);
    expect(calls).toContain("pcbx.eth|eth.pcbx.manufacturers");
    expect(calls).toContain("pcbx.eth|eth.pcbx.designers");
    expect(calls).toContain("verifier.pcbx.eth|addr");
  });

  it("returns an empty book when the registry has no lists", async () => {
    const book = await loadNameBook({ getText: async () => null, getAddress: async () => null }, ROOT);
    expect(book.records.map((r) => r.role)).toEqual(["verifier"]);
  });
});
