import { describe, expect, test } from "vitest";
import { canonicalize, MILL_CARD, MILL_RULES, registrationMessage, type Registration } from "@fabswarm/core";
import { privateKeyToAccount } from "viem/accounts";
import seed from "../registry.seed.json" with { type: "json" };
import { makeApi } from "./helpers.ts";

const A = privateKeyToAccount("0x1111111111111111111111111111111111111111111111111111111111111111");
const B = privateKeyToAccount("0x2222222222222222222222222222222222222222222222222222222222222222");
const now = () => Math.floor(Date.now() / 1000);
const lower = (a: { address: string }) => a.address.toLowerCase();

function mfr(account: { address: string }, over: Partial<Registration> = {}): Registration {
  return {
    v: 1, name: "fab2.fabswarm.eth", role: "manufacturer", address: lower(account), context: "A second desktop mill",
    endpoint: "http://localhost:8793", rules: MILL_RULES, rateCard: MILL_CARD, payTo: lower(account), signedAt: now(), ...over,
  } as Registration;
}

async function register(api: ReturnType<typeof makeApi>, signer: typeof A, registration: Registration) {
  const signature = await signer.signMessage({ message: registrationMessage(registration) });
  const res = await api.json("/registry/register", { registration, signature });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const seeded = () => {
  const api = makeApi({ t0: now() });
  api.registry.seed(seed.records);
  return api;
};

describe("POST /registry/register (agent self-registration)", () => {
  test("a manufacturer registers itself with one signed message: records written, listed under the root, readable by clients", async () => {
    const api = seeded();
    const r = await register(api, A, mfr(A));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: "fab2.fabswarm.eth", address: lower(A), role: "manufacturer", created: true });
    expect(await api.registry.getAddress("fab2.fabswarm.eth")).toBe(lower(A));
    expect(await api.registry.getText("fab2.fabswarm.eth", "eth.fabswarm.pcb.ratecard")).toBe(canonicalize(MILL_CARD));
    expect(await api.registry.getText("fab2.fabswarm.eth", "eth.fabswarm.pcb.rules")).toBe(canonicalize(MILL_RULES));
    expect(await api.registry.getText("fab2.fabswarm.eth", "eth.fabswarm.hedera-account")).toBe(lower(A));
    expect(await api.registry.getText("fab2.fabswarm.eth", "agent-endpoint[web]")).toBe("http://localhost:8793");
    expect(JSON.parse((await api.registry.getText("fabswarm.eth", "eth.fabswarm.manufacturers"))!)).toEqual(["mill.fabswarm.eth", "sim.fabswarm.eth", "fab2.fabswarm.eth"]);
    // over HTTP too, as HttpRegistry reads it
    const got = await api.app.request("/registry/fab2.fabswarm.eth/address");
    expect(await got.json()).toEqual({ address: lower(A) });
  });

  test("the owner updates its own rate card: a new version (new block), listed once, unchanged records keep their block", async () => {
    const api = seeded();
    await register(api, A, mfr(A, { signedAt: now() - 10 }));
    const card = { ...MILL_CARD, perHole: MILL_CARD.perHole + 1 };
    const r = await register(api, A, mfr(A, { rateCard: card }));
    expect(r.status).toBe(200);
    expect(r.body.created).toBe(false);
    expect(r.body.records.map((x: { key: string }) => x.key)).toEqual(["eth.fabswarm.pcb.ratecard", "eth.fabswarm.registered-at"]);
    expect(await api.registry.currentBlock("fab2.fabswarm.eth", "eth.fabswarm.pcb.ratecard")).toBe(2);
    expect(await api.registry.currentBlock("fab2.fabswarm.eth", "eth.fabswarm.pcb.rules")).toBe(1);
    expect(JSON.parse((await api.registry.getText("fabswarm.eth", "eth.fabswarm.manufacturers"))!).filter((n: string) => n === "fab2.fabswarm.eth")).toHaveLength(1);
  });

  test("first come, first served: another key cannot take or edit a registered name", async () => {
    const api = seeded();
    await register(api, A, mfr(A));
    const r = await register(api, B, mfr(B, { rateCard: { ...MILL_CARD, perHole: 0 } }));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("NAME_TAKEN");
    expect(await api.registry.getText("fab2.fabswarm.eth", "eth.fabswarm.pcb.ratecard")).toBe(canonicalize(MILL_CARD));
  });

  test("a seeded agent's name (records but no addr yet) is reserved", async () => {
    const api = seeded();
    const r = await register(api, A, mfr(A, { name: "mill.fabswarm.eth" }));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("NAME_RESERVED");
  });

  test("a signature by another key than the registration's address is refused (401), nothing written", async () => {
    const api = seeded();
    const reg = mfr(A);
    const signature = await B.signMessage({ message: registrationMessage(reg) });
    const res = await api.json("/registry/register", { registration: reg, signature });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe("BAD_SIGNATURE");
    expect(await api.registry.getAddress("fab2.fabswarm.eth")).toBeNull();
  });

  test("a tampered registration (signed one card, sent another) is refused", async () => {
    const api = seeded();
    const reg = mfr(A);
    const signature = await A.signMessage({ message: registrationMessage(reg) });
    const res = await api.json("/registry/register", { registration: { ...reg, rateCard: { ...MILL_CARD, perHole: 0 } }, signature });
    expect(res.status).toBe(401);
  });

  test("stale and replayed signatures are refused", async () => {
    const api = seeded();
    expect((await register(api, A, mfr(A, { signedAt: now() - 3600 }))).body.code).toBe("STALE_SIGNATURE");
    const t = now();
    expect((await register(api, A, mfr(A, { signedAt: t }))).status).toBe(200);
    const replay = await register(api, A, mfr(A, { signedAt: t - 5, rateCard: { ...MILL_CARD, perHole: 0 } }));
    expect(replay.status).toBe(409);
    expect(replay.body.code).toBe("REPLAYED");
  });

  test("bad input: a name outside the root, a designer with a rate card, a manufacturer without one", async () => {
    const api = seeded();
    expect((await register(api, A, mfr(A, { name: "fab2.other.eth" }))).body.code).toBe("BAD_NAME");
    expect((await register(api, A, mfr(A, { name: "a.b.fabswarm.eth" }))).body.code).toBe("BAD_NAME");
    const designerWithCard = { ...mfr(A), role: "designer" } as Registration;
    const r1 = await register(api, A, designerWithCard);
    expect(r1.status).toBe(400);
    expect(r1.body.code).toBe("BAD_REGISTRATION");
    expect(r1.body.message).toMatch(/a designer has no rules/);
    const { rateCard: _drop, ...noCard } = mfr(A);
    const r2 = await register(api, A, noCard as Registration);
    expect(r2.body.message).toMatch(/must publish its rateCard/);
  });

  test("a designer registers and is listed under the designers; it cannot then also list as a manufacturer", async () => {
    const api = seeded();
    const d: Registration = { v: 1, name: "d4.fabswarm.eth", role: "designer", address: lower(B), context: "Designer: my own placer", signedAt: now() - 5 };
    expect((await register(api, B, d)).status).toBe(200);
    expect(JSON.parse((await api.registry.getText("fabswarm.eth", "eth.fabswarm.designers"))!)).toContain("d4.fabswarm.eth");
    const r = await register(api, B, mfr(B, { name: "d4.fabswarm.eth" }));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("ROLE_CONFLICT");
  });

  test("a read-only API refuses registrations like every other write", async () => {
    const api = makeApi({ readOnly: true, t0: now() });
    const reg = mfr(A);
    const res = await api.json("/registry/register", { registration: reg, signature: await A.signMessage({ message: registrationMessage(reg) }) });
    expect(res.status).toBe(405);
  });
});
