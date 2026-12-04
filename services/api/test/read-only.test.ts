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
