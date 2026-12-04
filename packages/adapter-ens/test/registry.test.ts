import { describe, expect, test } from "vitest";
import { COIN_TYPE_ETH, COIN_TYPE_HEDERA_TESTNET, type EnsReader, EnsRegistry, mapKey, mapName, mapNameList, type TextLog, unmapNameList } from "../src/index.ts";

const R = "0x00000000000000000000000000000000000000e5" as const;
const alias = { fromRoot: "pcbx.eth", toRoot: "fabswarm.eth", fromKeyPrefix: "eth.pcbx.", toKeyPrefix: "eth.fabswarm." };

// An in-memory chain: texts[name][key], addresses[name][coinType], logs per (name, key).
function fakeReader(s: { texts?: Record<string, Record<string, string>>; addrs?: Record<string, Record<string, `0x${string}`>>; logs?: Record<string, TextLog[]> }) {
  const calls: string[] = [];
  const ids = new Map<string, bigint>();
  const reader: EnsReader = {
    async text(name, key) {
      calls.push(`text ${name} ${key}`);
      return s.texts?.[name]?.[key] ?? null;
    },
    async address(name, coinType) {
      calls.push(`addr ${name} ${coinType}`);
      return s.addrs?.[name]?.[String(coinType)] ?? null;
    },
    async record(name) {
      calls.push(`record ${name}`);
      if (!s.texts?.[name] && !Object.keys(s.logs ?? {}).some((k) => k.startsWith(`${name} `))) return null;
      if (!ids.has(name)) ids.set(name, BigInt(ids.size + 1));
      return { resolver: R, recordId: ids.get(name)! };
    },
    async textLogs(resolver, recordId, key, fromBlock) {
      const name = [...ids].find(([, id]) => id === recordId)![0];
      calls.push(`logs ${resolver} ${recordId} ${key} ${fromBlock}`);
      return [...(s.logs?.[`${name} ${key}`] ?? [])];
    },
  };
  return { reader, calls };
}

describe("EnsRegistry", () => {
  test("getText reads through the reader; empty is null", async () => {
    const { reader } = fakeReader({ texts: { "mill.fabswarm.eth": { description: "a mill" } } });
    const reg = new EnsRegistry({ reader, fromBlock: 1n });
    expect(await reg.getText("mill.fabswarm.eth", "description")).toBe("a mill");
    expect(await reg.getText("mill.fabswarm.eth", "url")).toBeNull();
  });

  test("with an alias the app's pcbx names and keys are read from the real root", async () => {
    const { reader, calls } = fakeReader({ texts: { "mill.fabswarm.eth": { "eth.fabswarm.pcb.ratecard": "{\"v\":2}" } } });
    const reg = new EnsRegistry({ reader, fromBlock: 1n, alias });
    expect(await reg.getText("mill.pcbx.eth", "eth.pcbx.pcb.ratecard")).toBe("{\"v\":2}");
    expect(calls).toEqual(["text mill.fabswarm.eth eth.fabswarm.pcb.ratecard"]);
  });

  test("name lists come back in the app's names, other values untouched", async () => {
    const { reader } = fakeReader({
      texts: { "fabswarm.eth": { "eth.fabswarm.manufacturers": "[\"mill.fabswarm.eth\",\"sim.fabswarm.eth\",\"other.eth\"]", description: "[\"mill.fabswarm.eth\"]" } },
    });
    const reg = new EnsRegistry({ reader, fromBlock: 1n, alias });
    expect(await reg.getText("pcbx.eth", "eth.pcbx.manufacturers")).toBe("[\"mill.pcbx.eth\",\"sim.pcbx.eth\",\"other.eth\"]");
    expect(await reg.getText("pcbx.eth", "description")).toBe("[\"mill.fabswarm.eth\"]");
  });

  test("getAddress prefers the Hedera testnet coin type, falls back to ETH, and is lower case", async () => {
    const H = "0xAbCdEf0000000000000000000000000000000001" as const;
    const E = "0x00000000000000000000000000000000000000E1" as const;
    const { reader } = fakeReader({ addrs: { "a.eth": { [String(COIN_TYPE_HEDERA_TESTNET)]: H, [String(COIN_TYPE_ETH)]: E }, "b.eth": { [String(COIN_TYPE_ETH)]: E } } });
    const reg = new EnsRegistry({ reader, fromBlock: 1n });
    expect(await reg.getAddress("a.eth")).toBe(H.toLowerCase());
    expect(await reg.getAddress("b.eth")).toBe(E.toLowerCase());
    expect(await reg.getAddress("c.eth")).toBeNull();
  });

  test("history is in chain order, one row per block (the last write in a block wins), from the configured block", async () => {
    const { reader, calls } = fakeReader({
      logs: {
        "mill.fabswarm.eth eth.fabswarm.pcb.ratecard": [
          { block: 200, logIndex: 3, value: "c" },
          { block: 100, logIndex: 7, value: "a" },
          { block: 200, logIndex: 1, value: "b" },
        ],
      },
    });
    const reg = new EnsRegistry({ reader, fromBlock: 99n, alias });
    expect(await reg.textHistory("mill.pcbx.eth", "eth.pcbx.pcb.ratecard")).toEqual([
      { block: 100, value: "a" },
      { block: 200, value: "c" },
    ]);
    expect(calls).toContain(`logs ${R} 1 eth.fabswarm.pcb.ratecard 99`);
    expect(await reg.currentBlock("mill.pcbx.eth", "eth.pcbx.pcb.ratecard")).toBe(200);
  });

  test("a name with no resolver, or a key never set, has no history and block 0", async () => {
    const { reader } = fakeReader({ texts: { "x.eth": { a: "1" } } });
    const reg = new EnsRegistry({ reader, fromBlock: 1n });
    expect(await reg.textHistory("nobody.eth", "a")).toEqual([]);
    expect(await reg.currentBlock("nobody.eth", "a")).toBe(0);
    expect(await reg.currentBlock("x.eth", "b")).toBe(0);
  });
});

describe("name aliasing", () => {
  test("maps the root and its subnames only", () => {
    expect(mapName("pcbx.eth", alias)).toBe("fabswarm.eth");
    expect(mapName("Mill.PCBX.eth", alias)).toBe("mill.fabswarm.eth");
    expect(mapName("verifier.pcbx.eth", alias)).toBe("verifier.fabswarm.eth");
    expect(mapName("notpcbx.eth", alias)).toBe("notpcbx.eth");
    expect(mapName("mill.pcbx.eth", undefined)).toBe("mill.pcbx.eth");
  });
  test("maps the key prefix only at the start", () => {
    expect(mapKey("eth.pcbx.pcb.rules", alias)).toBe("eth.fabswarm.pcb.rules");
    expect(mapKey("x.eth.pcbx.y", alias)).toBe("x.eth.pcbx.y");
    expect(mapKey("description", alias)).toBe("description");
  });
  test("maps name lists forward for writing, and back for reading", () => {
    const app = "[\"mill.pcbx.eth\",\"other.eth\"]";
    expect(mapNameList(app, alias)).toBe("[\"mill.fabswarm.eth\",\"other.eth\"]");
    expect(unmapNameList(mapNameList(app, alias), alias)).toBe(app);
    expect(mapNameList("{}", alias)).toBe("{}");
  });
  test("maps name lists back, and leaves anything else alone", () => {
    expect(unmapNameList("[\"fabswarm.eth\",\"d1.fabswarm.eth\"]", alias)).toBe("[\"pcbx.eth\",\"d1.pcbx.eth\"]");
    expect(unmapNameList("not json", alias)).toBe("not json");
    expect(unmapNameList("{\"a\":1}", alias)).toBe("{\"a\":1}");
    expect(unmapNameList("[1,2]", alias)).toBe("[1,2]");
  });
});
