import { describe, expect, test } from "vitest";
import { canonicalize, JLC_STYLE_CARD, JLC_STYLE_RULES, MILL_CARD, MILL_RULES, RateCard, Rules } from "@fabswarm/core";
import seed from "../registry.seed.json" with { type: "json" };
import { makeApi, OPERATOR } from "./helpers.ts";

describe("LocalRegistry", () => {
  test("each setText bumps that record's block; history keeps every value", async () => {
    const { registry } = makeApi();
    expect(registry.setText("mill.fabswarm.eth", "k", "one")).toBe(1);
    expect(registry.setText("mill.fabswarm.eth", "k", "two")).toBe(2);
    expect(registry.setText("sim.fabswarm.eth", "k", "other")).toBe(1);
    expect(await registry.getText("mill.fabswarm.eth", "k")).toBe("two");
    expect(await registry.currentBlock("mill.fabswarm.eth", "k")).toBe(2);
    expect(await registry.textHistory("mill.fabswarm.eth", "k")).toEqual([
      { block: 1, value: "one" },
      { block: 2, value: "two" },
    ]);
  });

  test("a missing record reads as null, block 0, empty history", async () => {
    const { registry } = makeApi();
    expect(await registry.getText("x.fabswarm.eth", "nope")).toBeNull();
    expect(await registry.currentBlock("x.fabswarm.eth", "nope")).toBe(0);
    expect(await registry.textHistory("x.fabswarm.eth", "nope")).toEqual([]);
  });

  test("getAddress reads the addr record", async () => {
    const { registry } = makeApi();
    expect(await registry.getAddress("d1.fabswarm.eth")).toBeNull();
    registry.setText("d1.fabswarm.eth", "addr", "0x00000000000000000000000000000000000000d1");
    expect(await registry.getAddress("d1.fabswarm.eth")).toBe("0x00000000000000000000000000000000000000d1");
  });

  test("seeding loads every record once; seeding again changes nothing", async () => {
    const { registry } = makeApi();
    expect(registry.seed(seed.records)).toBe(true);
    expect(registry.seed(seed.records)).toBe(false);
    expect(JSON.parse((await registry.getText("fabswarm.eth", "eth.fabswarm.manufacturers"))!)).toEqual(["mill.fabswarm.eth", "sim.fabswarm.eth"]);
    expect(await registry.currentBlock("mill.fabswarm.eth", "eth.fabswarm.pcb.ratecard")).toBe(1);
  });

  test("the seed publishes exactly core's reference cards and rules, as canonical text", async () => {
    const { registry } = makeApi();
    registry.seed(seed.records);
    for (const [name, card, rules] of [["mill.fabswarm.eth", MILL_CARD, MILL_RULES], ["sim.fabswarm.eth", JLC_STYLE_CARD, JLC_STYLE_RULES]] as const) {
      const cardText = (await registry.getText(name, "eth.fabswarm.pcb.ratecard"))!;
      expect(RateCard.parse(JSON.parse(cardText)), name).toEqual(card);
      expect(cardText, `${name}: stored text is canonical`).toBe(canonicalize(card));
      const rulesText = (await registry.getText(name, "eth.fabswarm.pcb.rules"))!;
      expect(Rules.parse(JSON.parse(rulesText)), name).toEqual(rules);
      expect(rulesText).toBe(canonicalize(rules));
    }
    expect(await registry.getText("sim.fabswarm.eth", "agent-context")).toMatch(/^SIMULATED/);
    expect(await registry.getText("verifier.fabswarm.eth", "eth.fabswarm.verifier.price")).toBe("10000000");
    expect(await registry.getText("fabswarm.eth", "eth.fabswarm.library")).toMatch(/^0x[0-9a-f]{64}$/); // Draft.library, checked against the image by a pipeline test
  });
});

describe("registry routes", () => {
  test("GET text returns value and block; GET history and address work", async () => {
    const { registry, app } = makeApi();
    registry.setText("mill.fabswarm.eth", "k", "v1");
    registry.setText("mill.fabswarm.eth", "addr", "0x00000000000000000000000000000000000000aa");
    expect(await (await app.request("/registry/mill.fabswarm.eth/text/k")).json()).toEqual({ value: "v1", block: 1 });
    expect(await (await app.request("/registry/mill.fabswarm.eth/history/k")).json()).toEqual([{ block: 1, value: "v1" }]);
    expect(await (await app.request("/registry/mill.fabswarm.eth/address")).json()).toEqual({ address: "0x00000000000000000000000000000000000000aa" });
  });

  test("GET of a missing record is 404", async () => {
    const { app } = makeApi();
    expect((await app.request("/registry/mill.fabswarm.eth/text/missing")).status).toBe(404);
    expect((await app.request("/registry/nobody.fabswarm.eth/address")).status).toBe(404);
  });

  test("keys with brackets (agent-endpoint[web]) work when URL-encoded", async () => {
    const { registry, app } = makeApi();
    registry.setText("mill.fabswarm.eth", "agent-endpoint[web]", "http://localhost:8791");
    const res = await app.request(`/registry/mill.fabswarm.eth/text/${encodeURIComponent("agent-endpoint[web]")}`);
    expect(((await res.json()) as { value: string }).value).toBe("http://localhost:8791");
  });

  test("PUT needs the operator token: 401 without, new block with", async () => {
    const { json } = makeApi();
    expect((await json("/registry/mill.fabswarm.eth/text/k", { value: "x" }, {}, "PUT")).status).toBe(401);
    expect((await json("/registry/mill.fabswarm.eth/text/k", { value: "x" }, { authorization: "Bearer wrong" }, "PUT")).status).toBe(401);
    const ok = await json("/registry/mill.fabswarm.eth/text/k", { value: "x" }, { authorization: `Bearer ${OPERATOR}` }, "PUT");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ block: 1 });
  });

  test("PUT with a non-string value is 400", async () => {
    const { json } = makeApi();
    const res = await json("/registry/mill.fabswarm.eth/text/k", { value: 5 }, { authorization: `Bearer ${OPERATOR}` }, "PUT");
    expect(res.status).toBe(400);
  });
});
