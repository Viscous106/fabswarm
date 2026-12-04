import { decodeFunctionData, getAddress as cs } from "viem";
import { describe, expect, test } from "vitest";
import { AGENT_NAME_ROLES, buildPlan, ensRecords, OPERATOR_REGISTRY_ROLES, RESOLVER_ALL_ROLES, saltOf, SEPOLIA, setupAbi } from "../src/index.ts";

const OP = "0x00000000000000000000000000000000000000a1" as const;
const MILL = "0x00000000000000000000000000000000000000b1" as const;
const D1 = "0x00000000000000000000000000000000000000b2" as const;
const alias = { fromRoot: "pcbx.eth", toRoot: "fabswarm.eth", fromKeyPrefix: "eth.pcbx.", toKeyPrefix: "eth.fabswarm." };
const seed = [
  { name: "pcbx.eth", key: "eth.pcbx.manufacturers", value: "[\"mill.pcbx.eth\"]" },
  { name: "pcbx.eth", key: "description", value: "market" },
  { name: "mill.pcbx.eth", key: "eth.pcbx.pcb.ratecard", value: "{\"v\":2}" },
  { name: "mill.pcbx.eth", key: "addr", value: "0xignored" },
  { name: "d1.pcbx.eth", key: "class", value: "Agent" },
];
const agents = [{ id: "mill", address: MILL, payee: true }, { id: "d1", address: D1, payee: false }];
const records = ensRecords({ seed, agents, appRoot: "pcbx.eth", alias });
const predict = async (salt: bigint) => `0x${salt.toString(16).padStart(64, "0").slice(0, 40)}` as `0x${string}`;
const plan = () => buildPlan({ operator: OP, records, secret: `0x${"5".repeat(64)}`, price: 8_000_021n, expiry: 2_000_000_000n, predict });

describe("ensRecords", () => {
  test("ENS names and keys, name lists mapped, addr left to the address record, hedera-account for payees only", () => {
    expect(records.root).toEqual({
      name: "fabswarm.eth", label: "fabswarm", address: null,
      texts: [{ key: "eth.fabswarm.manufacturers", value: "[\"mill.fabswarm.eth\"]" }, { key: "description", value: "market" }],
    });
    expect(records.agents).toEqual([
      { id: "mill", name: "mill.fabswarm.eth", label: "mill", address: MILL, texts: [{ key: "eth.fabswarm.pcb.ratecard", value: "{\"v\":2}" }, { key: "eth.fabswarm.hedera-account", value: MILL }] },
      { id: "d1", name: "d1.fabswarm.eth", label: "d1", address: D1, texts: [{ key: "class", value: "Agent" }] },
    ]);
  });
});

describe("buildPlan", () => {
  test("phase 0 deploys and commits, phase 1 registers; addresses are the factory's predictions", async () => {
    const p = await plan();
    expect(p.phases[0].map((c) => c.what.split(" ").slice(0, 2).join(" "))).toEqual([
      "deploy the", "deploy fabswarm.eth's", "deploy mill.fabswarm.eth's", "deploy d1.fabswarm.eth's", "mint 8000021", "approve the", "commit to",
    ]);
    expect(p.phases[1].map((c) => c.what)).toEqual([
      "register fabswarm.eth for 365 days", "name the subregistry's parent (fabswarm.eth)", `register mill.fabswarm.eth to ${MILL}`, `register d1.fabswarm.eth to ${D1}`,
    ]);
    expect(p.subregistry).toBe(await predict(saltOf("fabswarm", "registry")));
    expect(p.agentResolvers.mill).toBe(await predict(saltOf("fabswarm", "agent:mill")));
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
    expect(p.checks).toContainEqual({ name: "mill.fabswarm.eth", key: "eth.fabswarm.pcb.ratecard", expect: "{\"v\":2}" });
    expect(p.checks).toContainEqual({ name: "d1.fabswarm.eth", key: null, expect: D1 });
    expect(p.checks).toHaveLength(2 + 2 + 1 + 1 + 1);
  });

  test("what already exists is skipped, so an interrupted run can be repeated", async () => {
    const p = await buildPlan({
      operator: OP, records, secret: `0x${"5".repeat(64)}`, price: 1n, expiry: 1n, predict,
      skip: { subregistry: true, rootResolver: true, rootName: true, agentResolvers: ["mill"], agentNames: ["mill"] },
    });
    expect(p.phases[0].map((c) => c.what)).toEqual([expect.stringMatching(/^deploy d1\.fabswarm\.eth's resolver/)]);
    expect(p.phases[1].map((c) => c.what)).toEqual([`register d1.fabswarm.eth to ${D1}`]);
  });
});

describe("buildPlan: adopting a root name the operator already owns (fabswarm.eth was registered through the ENS app)", () => {
  const ZERO = "0x0000000000000000000000000000000000000000" as const;
  test("no fee, no commit, no registration: the owner points the name at our subregistry and resolver", async () => {
    const p = await buildPlan({ operator: OP, records, secret: `0x${"5".repeat(64)}`, price: 0n, expiry: 2_000_000_000n, predict, adopt: { tokenId: 42n, subregistry: ZERO, resolver: `0x${"77".repeat(20)}` } });
    const all = [...p.phases[0], ...p.phases[1]].map((c) => c.what);
    expect(all.some((w) => /mint|approve|commit|register fabswarm/.test(w))).toBe(false);
    const sub = p.phases[0].find((c) => c.what.startsWith("point fabswarm.eth at our subregistry"))!;
    expect(sub.to).toBe(SEPOLIA.ETHRegistry);
    expect(decodeFunctionData({ abi: setupAbi.registry, data: sub.data }).args).toEqual([42n, cs(p.subregistry)]);
    const res = p.phases[0].find((c) => c.what === "point fabswarm.eth at its resolver")!;
    expect(decodeFunctionData({ abi: setupAbi.registry, data: res.data }).args).toEqual([42n, cs(p.rootResolver)]);
    expect(p.phases[1].map((c) => c.what)).toContain(`register mill.fabswarm.eth to ${MILL}`);
  });
  test("a name already pointing at our contracts is left alone", async () => {
    const first = await plan();
    const p = await buildPlan({ operator: OP, records, secret: `0x${"5".repeat(64)}`, price: 0n, expiry: 2_000_000_000n, predict, adopt: { tokenId: 42n, subregistry: first.subregistry, resolver: first.rootResolver } });
    expect(p.phases[0].some((c) => c.what.startsWith("point"))).toBe(false);
  });
});
