import { decodeFunctionData, getAddress as cs } from "viem";
import { describe, expect, test } from "vitest";
import { AGENT_NAME_ROLES, buildPlan, ensRecords, OPERATOR_REGISTRY_ROLES, RESOLVER_ALL_ROLES, saltOf, SEPOLIA, setupAbi } from "../src/index.ts";

const OP = "0x00000000000000000000000000000000000000a1" as const;
const MILL = "0x00000000000000000000000000000000000000b1" as const;
const D1 = "0x00000000000000000000000000000000000000b2" as const;
const alias = { fromRoot: "fabswarm.eth", toRoot: "acme.eth", fromKeyPrefix: "eth.fabswarm.", toKeyPrefix: "eth.acme." };
const seed = [
  { name: "fabswarm.eth", key: "eth.fabswarm.manufacturers", value: "[\"mill.fabswarm.eth\"]" },
  { name: "fabswarm.eth", key: "description", value: "market" },
  { name: "mill.fabswarm.eth", key: "eth.fabswarm.pcb.ratecard", value: "{\"v\":2}" },
  { name: "mill.fabswarm.eth", key: "addr", value: "0xignored" },
  { name: "d1.fabswarm.eth", key: "class", value: "Agent" },
];
const agents = [{ id: "mill", address: MILL, payee: true }, { id: "d1", address: D1, payee: false }];
const records = ensRecords({ seed, agents, appRoot: "fabswarm.eth", alias });
const predict = async (salt: bigint) => `0x${salt.toString(16).padStart(64, "0").slice(0, 40)}` as `0x${string}`;
const plan = () => buildPlan({ operator: OP, records, secret: `0x${"5".repeat(64)}`, price: 8_000_021n, expiry: 2_000_000_000n, predict });

describe("ensRecords", () => {
  test("ENS names and keys, name lists mapped, addr left to the address record, hedera-account for payees only", () => {
    expect(records.root).toEqual({
      name: "acme.eth", label: "acme", address: null,
      texts: [{ key: "eth.acme.manufacturers", value: "[\"mill.acme.eth\"]" }, { key: "description", value: "market" }],
    });
    expect(records.agents).toEqual([
      { id: "mill", name: "mill.acme.eth", label: "mill", address: MILL, texts: [{ key: "eth.acme.pcb.ratecard", value: "{\"v\":2}" }, { key: "eth.acme.hedera-account", value: MILL }] },
      { id: "d1", name: "d1.acme.eth", label: "d1", address: D1, texts: [{ key: "class", value: "Agent" }] },
    ]);
  });
});

describe("ensRecords: the payee's hedera-account", () => {
  test("a Hedera account id replaces the EVM address as the record (x402 pays an account id); the address record is unchanged", () => {
    const r = ensRecords({ seed, agents: [{ id: "mill", address: MILL, payee: true, hederaAccount: "0.0.11711136" }, { id: "d1", address: D1, payee: false, hederaAccount: "0.0.5" }], appRoot: "fabswarm.eth", alias });
    const mill = r.agents.find((a) => a.id === "mill")!;
    expect(mill.texts).toContainEqual({ key: "eth.acme.hedera-account", value: "0.0.11711136" });
    expect(mill.address).toBe(MILL); // the ENS address record still names the agent that owns the name
    expect(r.agents.find((a) => a.id === "d1")!.texts.some((t) => t.key === "eth.acme.hedera-account")).toBe(false); // never for a non-payee
  });
});

describe("buildPlan", () => {
  test("phase 0 deploys and commits, phase 1 registers; addresses are the factory's predictions", async () => {
    const p = await plan();
    expect(p.phases[0].map((c) => c.what.split(" ").slice(0, 2).join(" "))).toEqual([
      "deploy the", "deploy acme.eth's", "deploy mill.acme.eth's", "deploy d1.acme.eth's", "mint 8000021", "approve the", "commit to",
    ]);
    expect(p.phases[1].map((c) => c.what)).toEqual([
      "register acme.eth for 365 days", "name the subregistry's parent (acme.eth)", `register mill.acme.eth to ${MILL}`, `register d1.acme.eth to ${D1}`,
    ]);
    expect(p.subregistry).toBe(await predict(saltOf("acme", "registry")));
    expect(p.agentResolvers.mill).toBe(await predict(saltOf("acme", "agent:mill")));
  });

  test("a new setup version is a whole new set of addresses; version 1 is the default and keeps the original salts", async () => {
    expect(saltOf("acme", "registry")).toBe(saltOf("acme", "registry", 1));
    expect(saltOf("acme", "registry", 2)).not.toBe(saltOf("acme", "registry", 1));
    const v1 = await plan();
    const v2 = await buildPlan({ operator: OP, records, secret: `0x${"5".repeat(64)}`, price: 8_000_021n, expiry: 2_000_000_000n, predict, version: 2 });
    expect(v2.subregistry).toBe(await predict(saltOf("acme", "registry", 2)));
    expect(v2.subregistry).not.toBe(v1.subregistry);
    expect(v2.rootResolver).not.toBe(v1.rootResolver);
    for (const id of ["mill", "d1"]) expect(v2.agentResolvers[id]).not.toBe(v1.agentResolvers[id]);
    // The deploy calls carry the new salts too, not only the predictions.
    const deploys = v2.phases[0].filter((c) => c.to === SEPOLIA.VerifiableFactory).map((c) => decodeFunctionData({ abi: setupAbi.factory, data: c.data }).args[1]);
    expect(deploys).toEqual([saltOf("acme", "registry", 2), saltOf("acme", "root", 2), saltOf("acme", "agent:mill", 2), saltOf("acme", "agent:d1", 2)]);
  });

  test("a setup version that is not a positive integer is refused", async () => {
    for (const version of [0, -1, 1.5]) {
      await expect(buildPlan({ operator: OP, records, secret: `0x${"5".repeat(64)}`, price: 0n, expiry: 2_000_000_000n, predict, version })).rejects.toThrow(/positive integer/);
    }
  });

  test("each agent's resolver grants roles to that agent only; the operator gets none", async () => {
    const p = await plan();
    const millDeploy = decodeFunctionData({ abi: setupAbi.factory, data: p.phases[0][2]!.data });
    expect(millDeploy.args[0]).toBe(cs(SEPOLIA.PermissionedResolverImpl));
    const init = decodeFunctionData({ abi: setupAbi.resolver, data: millDeploy.args[2] as `0x${string}` });
    expect(init.args[0]).toEqual([{ account: cs(MILL), roleBitmap: RESOLVER_ALL_ROLES }]);
    expect((init.args[1] as unknown[]).length).toBe(2 + 2); // two texts, the address under two coin types
  });

  test("the operator can register and renew on the subregistry but not unregister; agents own their names", async () => {
    const p = await plan();
    const reg = decodeFunctionData({ abi: setupAbi.factory, data: p.phases[0][0]!.data });
    const init = decodeFunctionData({ abi: setupAbi.userRegistry, data: reg.args[2] as `0x${string}` });
    expect(init.args[0]).toEqual([{ account: cs(OP), roleBitmap: OPERATOR_REGISTRY_ROLES }]);
    expect(OPERATOR_REGISTRY_ROLES & (1n << 12n)).toBe(0n); // ROLE_UNREGISTER
    const millName = decodeFunctionData({ abi: setupAbi.userRegistry, data: p.phases[1][2]!.data });
    expect(millName.args).toEqual(["mill", cs(MILL), "0x0000000000000000000000000000000000000000", cs(p.agentResolvers.mill!), AGENT_NAME_ROLES, 2_000_000_000n]);
  });

  test("checks cover every text and every address", async () => {
    const p = await plan();
    expect(p.checks).toContainEqual({ name: "mill.acme.eth", key: "eth.acme.pcb.ratecard", expect: "{\"v\":2}" });
    expect(p.checks).toContainEqual({ name: "d1.acme.eth", key: null, expect: D1 });
    expect(p.checks).toHaveLength(2 + 2 + 1 + 1 + 1);
  });

  test("what already exists is skipped, so an interrupted run can be repeated", async () => {
    const p = await buildPlan({
      operator: OP, records, secret: `0x${"5".repeat(64)}`, price: 1n, expiry: 1n, predict,
      skip: { subregistry: true, rootResolver: true, rootName: true, agentResolvers: ["mill"], agentNames: ["mill"] },
    });
    expect(p.phases[0].map((c) => c.what)).toEqual([expect.stringMatching(/^deploy d1\.acme\.eth's resolver/)]);
    expect(p.phases[1].map((c) => c.what)).toEqual([`register d1.acme.eth to ${D1}`]);
  });
});

describe("buildPlan: adopting a root name the operator already owns (acme.eth was registered through the ENS app)", () => {
  const ZERO = "0x0000000000000000000000000000000000000000" as const;
  test("no fee, no commit, no registration: the owner points the name at our subregistry and resolver", async () => {
    const p = await buildPlan({ operator: OP, records, secret: `0x${"5".repeat(64)}`, price: 0n, expiry: 2_000_000_000n, predict, adopt: { tokenId: 42n, subregistry: ZERO, resolver: `0x${"77".repeat(20)}` } });
    const all = [...p.phases[0], ...p.phases[1]].map((c) => c.what);
    expect(all.some((w) => /mint|approve|commit|register acme/.test(w))).toBe(false);
    const sub = p.phases[0].find((c) => c.what.startsWith("point acme.eth at our subregistry"))!;
    expect(sub.to).toBe(SEPOLIA.ETHRegistry);
    expect(decodeFunctionData({ abi: setupAbi.registry, data: sub.data }).args).toEqual([42n, cs(p.subregistry)]);
    const res = p.phases[0].find((c) => c.what === "point acme.eth at its resolver")!;
    expect(decodeFunctionData({ abi: setupAbi.registry, data: res.data }).args).toEqual([42n, cs(p.rootResolver)]);
    expect(p.phases[1].map((c) => c.what)).toContain(`register mill.acme.eth to ${MILL}`);
  });
  test("a name already pointing at our contracts is left alone", async () => {
    const first = await plan();
    const p = await buildPlan({ operator: OP, records, secret: `0x${"5".repeat(64)}`, price: 0n, expiry: 2_000_000_000n, predict, adopt: { tokenId: 42n, subregistry: first.subregistry, resolver: first.rootResolver } });
    expect(p.phases[0].some((c) => c.what.startsWith("point"))).toBe(false);
  });
});
