import { describe, expect, test } from "vitest";
import { makeApi, OPERATOR } from "@fabswarm/api/testing";
import seedFile from "@fabswarm/api/seed" with { type: "json" };
import { generateEnv, parseActors, parseEnv } from "../src/keys.ts";
import { cardsOf, hederaAccountOf, seed } from "../src/seed.ts";

const setup = (over: { faucet?: boolean } = {}) => {
  const env = parseEnv(generateEnv());
  const actors = parseActors(env, "fabswarm.eth");
  const verifier = actors.find((a) => a.id === "verifier")!;
  const api = makeApi({ verifier: verifier.address as `0x${string}`, faucet: over.faucet });
  api.registry.seed(seedFile.records);
  const run = (token = OPERATOR) => seed({ apiUrl: "http://api.test", token, actors, fetch: api.fetch, log: () => {} });
  const balance = (address: string) => api.ledger.balances().find((b) => b.address === address)?.balance ?? 0;
  return { api, actors, run, balance, by: (id: string) => actors.find((a) => a.id === id)! };
};

describe("seed", () => {
  test("gives every named actor its address, and the payees their hedera-account", async () => {
    const s = setup();
    await s.run();
    for (const a of s.actors.filter((x) => x.name)) expect(await s.api.registry.getAddress(a.name!), a.name).toBe(a.address);
    for (const id of ["mill", "sim", "verifier"]) expect(await s.api.registry.getText(s.by(id).name!, "eth.fabswarm.hedera-account"), id).toBe(s.by(id).address);
  });

  test("with x402 payments the payees' hedera-account is their Hedera account id (the buyers refuse an EVM address as payTo); addr stays the EVM address", async () => {
    const s = setup();
    const ids: Record<string, string> = { mill: "0.0.1001", sim: "0.0.1002", verifier: "0.0.1003" };
    await seed({ apiUrl: "http://api.test", token: OPERATOR, actors: s.actors, fetch: s.api.fetch, log: () => {}, payeeAccount: async (a) => ids[a.id]! });
    for (const id of ["mill", "sim", "verifier"]) {
      expect(await s.api.registry.getText(s.by(id).name!, "eth.fabswarm.hedera-account"), id).toBe(ids[id]);
      expect(await s.api.registry.getAddress(s.by(id).name!), id).toBe(s.by(id).address);
    }
  });

  test("hederaAccountOf asks the mirror node for the account behind an EVM address, and says so when there is none", async () => {
    const asked: string[] = [];
    const mirror = (async (url: RequestInfo | URL) => {
      asked.push(String(url));
      return String(url).endsWith("/0xaaaa") ? new Response(JSON.stringify({ account: "0.0.11711134" })) : new Response("{}", { status: 404 });
    }) as typeof fetch;
    expect(await hederaAccountOf("0xaaaa", { mirror: "https://mirror.test/api/v1/", fetch: mirror })).toBe("0.0.11711134");
    expect(asked).toEqual(["https://mirror.test/api/v1/accounts/0xaaaa"]);
    await expect(hederaAccountOf("0xbbbb", { mirror: "https://mirror.test/api/v1", fetch: mirror })).rejects.toThrow(/no Hedera account for 0xbbbb.*404/);
  });

  test("writes the verifier's hedera-account last: the API's indexer starts when it appears, so the mill's and sim's must be there first", async () => {
    const s = setup();
    const puts: string[] = [];
    const spy = (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT" && String(url).endsWith("/text/eth.fabswarm.hedera-account")) puts.push(decodeURIComponent(String(url).split("/registry/")[1]!.split("/")[0]!));
      return s.api.fetch(url, init);
    };
    await seed({ apiUrl: "http://api.test", token: OPERATOR, actors: s.actors, fetch: spy as typeof fetch, log: () => {} });
    expect(puts).toHaveLength(3);
    expect(puts[2]).toBe(s.by("verifier").name);
  });

  test("brings an old rate card in a kept database up to the seed file's version, as a new version; a current one is left alone", async () => {
    const s = setup();
    const card = seedFile.records.find((r) => r.name === "mill.fabswarm.eth" && r.key === "eth.fabswarm.pcb.ratecard")!;
    // a database from before the change: the mill refused boards under 10 x 10 mm
    const old = card.value.replace('"minHeight":500,"minWidth":500', '"minHeight":1000,"minWidth":1000');
    expect(old).not.toBe(card.value);
    s.api.registry.setText("mill.fabswarm.eth", "eth.fabswarm.pcb.ratecard", old);
    const lines: string[] = [];
    const cards = cardsOf(seedFile.records);
    expect(cards.map((c) => `${c.name} ${c.key}`).sort()).toEqual(["mill.fabswarm.eth eth.fabswarm.pcb.ratecard", "mill.fabswarm.eth eth.fabswarm.pcb.rules", "sim.fabswarm.eth eth.fabswarm.pcb.ratecard", "sim.fabswarm.eth eth.fabswarm.pcb.rules"]);
    await seed({ apiUrl: "http://api.test", token: OPERATOR, actors: s.actors, fetch: s.api.fetch, log: (l) => lines.push(l), cards });
    expect(await s.api.registry.getText("mill.fabswarm.eth", "eth.fabswarm.pcb.ratecard")).toBe(card.value);
    expect((await s.api.registry.textHistory("mill.fabswarm.eth", "eth.fabswarm.pcb.ratecard")).map((h) => h.value)).toEqual([card.value, old, card.value]);
    expect(lines.filter((l) => /updated to the seed file's version/.test(l))).toEqual(["registry: mill.fabswarm.eth eth.fabswarm.pcb.ratecard updated to the seed file's version (a new version in its history)"]);
    const block = await s.api.registry.currentBlock("mill.fabswarm.eth", "eth.fabswarm.pcb.ratecard");
    const simBlock = await s.api.registry.currentBlock("sim.fabswarm.eth", "eth.fabswarm.pcb.ratecard");
    await seed({ apiUrl: "http://api.test", token: OPERATOR, actors: s.actors, fetch: s.api.fetch, log: () => {}, cards });
    expect(await s.api.registry.currentBlock("mill.fabswarm.eth", "eth.fabswarm.pcb.ratecard")).toBe(block);
    expect(await s.api.registry.currentBlock("sim.fabswarm.eth", "eth.fabswarm.pcb.ratecard")).toBe(simBlock);
  });

  test("funds the client and the designers, and nobody else", async () => {
    const s = setup();
    await s.run();
    expect(s.balance(s.by("client").address)).toBe(10_000_000_000); // 100 HBAR
    for (const d of ["d1", "d2", "d3"]) expect(s.balance(s.by(d).address), d).toBe(200_000_000);
    for (const id of ["mill", "sim", "verifier"]) expect(s.balance(s.by(id).address), id).toBe(0);
  });

  test("running it again changes nothing: no new registry blocks, no more money", async () => {
    const s = setup();
    await s.run();
    const before = await s.api.registry.currentBlock("mill.fabswarm.eth", "addr");
    const hedera = await s.api.registry.currentBlock("mill.fabswarm.eth", "eth.fabswarm.hedera-account");
    await s.run();
    expect(await s.api.registry.currentBlock("mill.fabswarm.eth", "addr")).toBe(before);
    expect(await s.api.registry.currentBlock("mill.fabswarm.eth", "eth.fabswarm.hedera-account")).toBe(hedera);
    expect(s.balance(s.by("client").address)).toBe(10_000_000_000);
  });

  test("tops a spent account back up to its target, only by the shortfall", async () => {
    const s = setup();
    await s.run();
    s.api.ledger.transfer(s.by("d1").address, s.by("sim").address, 50_000_000, "test");
    await s.run();
    expect(s.balance(s.by("d1").address)).toBe(200_000_000);
  });

  test("a wrong operator token is reported as such, and nothing is changed", async () => {
    const s = setup();
    await expect(s.run("nope")).rejects.toThrow(/operator token|401/);
    expect(await s.api.registry.getAddress("mill.fabswarm.eth")).toBeNull();
  });

  test("an API without the dev faucet says so instead of silently skipping the money", async () => {
    const s = setup({ faucet: false });
    await expect(s.run()).rejects.toThrow(/faucet/);
  });

  test("returns the table of names and addresses it printed", async () => {
    const s = setup();
    const rows = await s.run();
    expect(rows).toContainEqual({ name: "mill.fabswarm.eth", address: s.by("mill").address });
    expect(rows.map((r) => r.name)).not.toContain(undefined);
  });

  describe("without the faucet (chain mode: the actors are funded on the chain by chain-setup)", () => {
    test("writes the registry and neither reads the ledger nor calls the faucet", async () => {
      const s = setup({ faucet: false });
      const urls: string[] = [];
      const spy = ((input: string | URL | Request, init?: RequestInit) => (urls.push(`${init?.method ?? "GET"} ${new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname}`), s.api.fetch(input, init))) as typeof fetch;
      const rows = await seed({ apiUrl: "http://api.test", token: OPERATOR, actors: s.actors, fetch: spy, log: () => {}, faucet: false });
      for (const a of s.actors.filter((x) => x.name)) expect(await s.api.registry.getAddress(a.name!), a.name).toBe(a.address);
      expect(rows.length).toBeGreaterThan(0);
      expect(urls.filter((u) => u.includes("/ledger/"))).toEqual([]);
    });
  });
});
