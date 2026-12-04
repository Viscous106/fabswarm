import { describe, expect, test } from "vitest";
import { makeApi, OPERATOR } from "@pcbx/api/testing";
import seedFile from "@pcbx/api/seed" with { type: "json" };
import { generateEnv, parseActors, parseEnv } from "../src/keys.ts";
import { seed } from "../src/seed.ts";

const setup = (over: { faucet?: boolean } = {}) => {
  const env = parseEnv(generateEnv());
  const actors = parseActors(env, "pcbx.eth");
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
    for (const id of ["mill", "sim", "verifier"]) expect(await s.api.registry.getText(s.by(id).name!, "eth.pcbx.hedera-account"), id).toBe(s.by(id).address);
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
    const before = await s.api.registry.currentBlock("mill.pcbx.eth", "addr");
    const hedera = await s.api.registry.currentBlock("mill.pcbx.eth", "eth.pcbx.hedera-account");
    await s.run();
    expect(await s.api.registry.currentBlock("mill.pcbx.eth", "addr")).toBe(before);
    expect(await s.api.registry.currentBlock("mill.pcbx.eth", "eth.pcbx.hedera-account")).toBe(hedera);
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
    expect(await s.api.registry.getAddress("mill.pcbx.eth")).toBeNull();
  });

  test("an API without the dev faucet says so instead of silently skipping the money", async () => {
    const s = setup({ faucet: false });
    await expect(s.run()).rejects.toThrow(/faucet/);
  });

  test("returns the table of names and addresses it printed", async () => {
    const s = setup();
    const rows = await s.run();
    expect(rows).toContainEqual({ name: "mill.pcbx.eth", address: s.by("mill").address });
    expect(rows.map((r) => r.name)).not.toContain(undefined);
  });
});
