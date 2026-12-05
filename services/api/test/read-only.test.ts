// PCBX_READ_ONLY=1 (the public API on the shared Hetzner box): every request that is not a read is refused before it reaches a route,
// so nobody can fill the disk through POST /files or add rows through POST /logs/quote or PUT /registry.
import { describe, expect, it } from "vitest";
import { hashBytes } from "@fabswarm/core";
import { putFile } from "../src/files.ts";
import { makeApi } from "../src/testing.ts";

describe("read-only API", () => {
  it("refuses POST /files with 405 READ_ONLY and stores nothing", async () => {
    const { app } = makeApi({ readOnly: true });
    const bytes = new Uint8Array([1, 2, 3]);
    const res = await app.request("/files", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
    expect(res.status).toBe(405);
    expect(await res.json()).toEqual({ code: "READ_ONLY" });
    expect((await app.request(`/files/${hashBytes(bytes)}`)).status).toBe(404);
  });

  it("refuses every write route and every write method, whatever the path", async () => {
    const { app } = makeApi({ readOnly: true });
    for (const [method, path] of [
      ["POST", "/logs/quote"],
      ["POST", "/jobs"],
      ["POST", "/ledger/transfer"],
      ["POST", "/ledger/faucet"],
      ["PUT", "/registry/mill.fabswarm.eth/text/eth.fabswarm.rate-card"],
      ["DELETE", "/files/0x00"],
      ["PATCH", "/anything"],
    ] as const) {
      const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: "{}" });
      expect(res.status, `${method} ${path}`).toBe(405);
      expect(await res.json()).toEqual({ code: "READ_ONLY" });
    }
  });

  it("still serves reads: health, balances, and a stored file", async () => {
    const { app, db } = makeApi({ readOnly: true });
    const bytes = new Uint8Array([9, 8, 7]);
    const hash = putFile(db, bytes, "application/octet-stream");
    expect((await app.request("/health")).status).toBe(200);
    expect((await app.request("/ledger/balances")).status).toBe(200);
    const file = await app.request(`/files/${hash}`);
    expect(file.status).toBe(200);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
  });

  it("is off by default: POST /files still works on the local market API", async () => {
    const { app } = makeApi();
    const res = await app.request("/files", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array([4, 5]) });
    expect(res.status).toBe(200);
  });
});

// The shared public API lets the trusted agents and the website's control panel write, and nobody else: a bearer token opens exactly
// POST /files and POST /logs/quote while PCBX_READ_ONLY=1 refuses everything else.
describe("read-only API with a write token", () => {
  const TOKEN = "a-long-enough-write-token-0123456789";
  const post = (app: ReturnType<typeof makeApi>["app"], path: string, auth: string | null, method = "POST", body: Uint8Array | string = new Uint8Array([1, 2, 3])) =>
    app.request(path, { method, headers: { "content-type": "application/octet-stream", ...(auth === null ? {} : { authorization: auth }) }, body });

  it("POST /files with the right bearer is stored and served", async () => {
    const { app } = makeApi({ readOnly: true, writeToken: TOKEN });
    const bytes = new Uint8Array([7, 7, 7]);
    const res = await post(app, "/files", `Bearer ${TOKEN}`, "POST", bytes);
    expect(res.status).toBe(200);
    const { hash } = (await res.json()) as { hash: string };
    expect(hash).toBe(hashBytes(bytes));
    expect(new Uint8Array(await (await app.request(`/files/${hash}`)).arrayBuffer())).toEqual(bytes);
  });

  it("POST /logs/quote with the right bearer reaches its route (not 405)", async () => {
    const { app } = makeApi({ readOnly: true, writeToken: TOKEN });
    const res = await post(app, "/logs/quote", `Bearer ${TOKEN}`, "POST", "{}");
    expect(res.status).not.toBe(405);
  });

  it.each([
    ["no Authorization header", null],
    ["a wrong token of the same length", `Bearer ${"b".repeat(TOKEN.length)}`],
    ["a wrong token of another length", "Bearer nope"],
    ["the right token under another scheme", `Basic ${TOKEN}`],
    ["the right token without a scheme", TOKEN],
    ["the scheme alone", "Bearer "],
  ])("%s is refused 405 READ_ONLY and stores nothing", async (_name, auth) => {
    const { app } = makeApi({ readOnly: true, writeToken: TOKEN });
    for (const path of ["/files", "/logs/quote"]) {
      const res = await post(app, path, auth);
      expect(res.status, path).toBe(405);
      expect(await res.json()).toEqual({ code: "READ_ONLY" });
    }
    expect((await app.request(`/files/${hashBytes(new Uint8Array([1, 2, 3]))}`)).status).toBe(404);
  });

  it("the token opens nothing but those two routes: every other write stays 405", async () => {
    const { app } = makeApi({ readOnly: true, writeToken: TOKEN });
    for (const [method, path] of [
      ["POST", "/jobs"],
      ["POST", "/jobs/1/finalize"],
      ["POST", "/ledger/transfer"],
      ["POST", "/ledger/faucet"],
      ["PUT", "/registry/mill.fabswarm.eth/text/eth.fabswarm.rate-card"],
      ["DELETE", "/files/0x00"],
      ["PUT", "/files"],
      ["POST", "/files/0x00"],
      ["PATCH", "/logs/quote"],
    ] as const) {
      const res = await post(app, path, `Bearer ${TOKEN}`, method, "{}");
      expect(res.status, `${method} ${path}`).toBe(405);
    }
  });

  it("without a configured token a Bearer header opens nothing", async () => {
    const { app } = makeApi({ readOnly: true });
    expect((await post(app, "/files", `Bearer ${TOKEN}`)).status).toBe(405);
    expect((await post(app, "/files", "Bearer ")).status).toBe(405);
  });

  it("a token shorter than 16 characters is refused at start-up, an empty one means none", () => {
    expect(() => makeApi({ readOnly: true, writeToken: "short" })).toThrow(/PCBX_WRITE_TOKEN/);
    expect(() => makeApi({ readOnly: true, writeToken: "" })).not.toThrow();
  });

  it("a write token without PCBX_READ_ONLY is a configuration error, not a silently open API", () => {
    expect(() => makeApi({ writeToken: TOKEN })).toThrow(/PCBX_READ_ONLY/);
  });

  it("token uploads stop at the total-size cap (507 STORE_FULL); a file already stored is still accepted, and reads are unaffected", async () => {
    const { app } = makeApi({ readOnly: true, writeToken: TOKEN, maxStoreBytes: 10 });
    const first = new Uint8Array([1, 2, 3, 4, 5, 6]);
    expect((await post(app, "/files", `Bearer ${TOKEN}`, "POST", first)).status).toBe(200);
    const over = await post(app, "/files", `Bearer ${TOKEN}`, "POST", new Uint8Array([9, 9, 9, 9, 9, 9]));
    expect(over.status).toBe(507);
    expect(await over.json()).toEqual({ code: "STORE_FULL" });
    expect((await post(app, "/files", `Bearer ${TOKEN}`, "POST", first)).status).toBe(200); // same bytes: nothing new to store
    expect((await app.request(`/files/${hashBytes(first)}`)).status).toBe(200);
    expect((await app.request(`/files/${hashBytes(new Uint8Array([9, 9, 9, 9, 9, 9]))}`)).status).toBe(404);
  });
});

