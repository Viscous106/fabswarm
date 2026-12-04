import { describe, expect, test } from "vitest";
import { hashJson, RateCard, Rules } from "@pcbx/core";
import seed from "../registry.seed.json" with { type: "json" };
import { makeApi, OPERATOR } from "./helpers.ts";

describe("LocalRegistry", () => {
  test("each setText bumps that record's block; history keeps every value", async () => {
    const { registry } = makeApi();
    expect(registry.setText("mill.pcbx.eth", "k", "one")).toBe(1);
    expect(registry.setText("mill.pcbx.eth", "k", "two")).toBe(2);
    expect(registry.setText("sim.pcbx.eth", "k", "other")).toBe(1);
    expect(await registry.getText("mill.pcbx.eth", "k")).toBe("two");
    expect(await registry.currentBlock("mill.pcbx.eth", "k")).toBe(2);
    expect(await registry.textHistory("mill.pcbx.eth", "k")).toEqual([
      { block: 1, value: "one" },
      { block: 2, value: "two" },
    ]);
  });

  test("a missing record reads as null, block 0, empty history", async () => {
    const { registry } = makeApi();
    expect(await registry.getText("x.pcbx.eth", "nope")).toBeNull();
    expect(await registry.currentBlock("x.pcbx.eth", "nope")).toBe(0);
    expect(await registry.textHistory("x.pcbx.eth", "nope")).toEqual([]);
  });

  test("getAddress reads the addr record", async () => {
    const { registry } = makeApi();
    expect(await registry.getAddress("d1.pcbx.eth")).toBeNull();
    registry.setText("d1.pcbx.eth", "addr", "0x00000000000000000000000000000000000000d1");
    expect(await registry.getAddress("d1.pcbx.eth")).toBe("0x00000000000000000000000000000000000000d1");
  });

  test("seeding loads every record once; seeding again changes nothing", async () => {
    const { registry } = makeApi();
    expect(registry.seed(seed.records)).toBe(true);
    expect(registry.seed(seed.records)).toBe(false);
    expect(JSON.parse((await registry.getText("pcbx.eth", "eth.pcbx.manufacturers"))!)).toEqual(["mill.pcbx.eth", "sim.pcbx.eth"]);
    expect(await registry.currentBlock("mill.pcbx.eth", "eth.pcbx.pcb.ratecard")).toBe(1);
  });

  test("the seeded rules and rate cards are valid and canonical, with the HLD §9.4 demo numbers", async () => {
    const { registry } = makeApi();
    registry.seed(seed.records);
    const millText = (await registry.getText("mill.pcbx.eth", "eth.pcbx.pcb.ratecard"))!;
    const mill = RateCard.parse(JSON.parse(millText));
    expect(mill).toEqual({ v: 1, base: 50000000, perCm2: 2000000, perHole: 100000, perExtraLayer: 30000000 });
    const sim = RateCard.parse(JSON.parse((await registry.getText("sim.pcbx.eth", "eth.pcbx.pcb.ratecard"))!));
    expect(sim.base).toBe(30000000);
    for (const name of ["mill.pcbx.eth", "sim.pcbx.eth"]) {
      const text = (await registry.getText(name, "eth.pcbx.pcb.rules"))!;
      expect(Rules.parse(JSON.parse(text)).minTrack).toBe(40);
    }
    expect(hashJson(JSON.parse(millText))).toBe(hashJson(mill)); // stored text is canonical
    expect(await registry.getText("sim.pcbx.eth", "agent-context")).toMatch(/^SIMULATED/);
    expect(await registry.getText("verifier.pcbx.eth", "eth.pcbx.verifier.price")).toBe("10000000");
    expect(await registry.getText("pcbx.eth", "eth.pcbx.library")).toMatch(/^0x[0-9a-f]{64}$/); // Draft.library, checked against the image by a pipeline test
  });
});

describe("registry routes", () => {
  test("GET text returns value and block; GET history and address work", async () => {
    const { registry, app } = makeApi();
    registry.setText("mill.pcbx.eth", "k", "v1");
    registry.setText("mill.pcbx.eth", "addr", "0x00000000000000000000000000000000000000aa");
    expect(await (await app.request("/registry/mill.pcbx.eth/text/k")).json()).toEqual({ value: "v1", block: 1 });
    expect(await (await app.request("/registry/mill.pcbx.eth/history/k")).json()).toEqual([{ block: 1, value: "v1" }]);
    expect(await (await app.request("/registry/mill.pcbx.eth/address")).json()).toEqual({ address: "0x00000000000000000000000000000000000000aa" });
  });

  test("GET of a missing record is 404", async () => {
    const { app } = makeApi();
    expect((await app.request("/registry/mill.pcbx.eth/text/missing")).status).toBe(404);
    expect((await app.request("/registry/nobody.pcbx.eth/address")).status).toBe(404);
  });

  test("keys with brackets (agent-endpoint[web]) work when URL-encoded", async () => {
    const { registry, app } = makeApi();
    registry.setText("mill.pcbx.eth", "agent-endpoint[web]", "http://localhost:8791");
    const res = await app.request(`/registry/mill.pcbx.eth/text/${encodeURIComponent("agent-endpoint[web]")}`);
    expect(((await res.json()) as { value: string }).value).toBe("http://localhost:8791");
  });

  test("PUT needs the operator token: 401 without, new block with", async () => {
    const { json } = makeApi();
    expect((await json("/registry/mill.pcbx.eth/text/k", { value: "x" }, {}, "PUT")).status).toBe(401);
    expect((await json("/registry/mill.pcbx.eth/text/k", { value: "x" }, { authorization: "Bearer wrong" }, "PUT")).status).toBe(401);
    const ok = await json("/registry/mill.pcbx.eth/text/k", { value: "x" }, { authorization: `Bearer ${OPERATOR}` }, "PUT");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ block: 1 });
  });

  test("PUT with a non-string value is 400", async () => {
    const { json } = makeApi();
    const res = await json("/registry/mill.pcbx.eth/text/k", { value: 5 }, { authorization: `Bearer ${OPERATOR}` }, "PUT");
    expect(res.status).toBe(400);
  });
});
