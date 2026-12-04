import { describe, expect, test } from "vitest";
import { hashBytes } from "@fabswarm/core";
import { makeApi } from "./helpers.ts";

const bytes = new Uint8Array([123, 34, 97, 34, 58, 49, 125]); // {"a":1}
const upload = async (app: ReturnType<typeof makeApi>["app"], body: Uint8Array) =>
  ((await (await app.request("/files", { method: "POST", body })).json()) as { hash: string }).hash;

describe("content-addressed files", () => {
  test("POST returns the keccak hash of the bytes, the same hash for the same bytes twice", async () => {
    const { app } = makeApi();
    const h1 = await upload(app, bytes);
    expect(h1).toBe(hashBytes(bytes));
    expect(await upload(app, bytes)).toBe(h1);
  });

  test("GET returns exactly the stored bytes, and tells browsers not to sniff them", async () => {
    const { app } = makeApi();
    const hash = await upload(app, bytes);
    const res = await app.request(`/files/${hash}`);
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(bytes));
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("GET of an unknown hash is 404", async () => {
    const { app } = makeApi();
    expect((await app.request(`/files/0x${"00".repeat(32)}`)).status).toBe(404);
  });

  test("GET of something that is not a lowercase hash is 400", async () => {
    const { app } = makeApi();
    expect((await app.request("/files/not-a-hash")).status).toBe(400);
  });

  test("a body over 2,000,000 bytes is refused with 413", async () => {
    const { app } = makeApi();
    const res = await app.request("/files", { method: "POST", body: new Uint8Array(2_000_001) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ code: "TOO_LARGE" });
  });

  test("an empty body is refused with 400", async () => {
    const { app } = makeApi();
    expect((await app.request("/files", { method: "POST", body: new Uint8Array(0) })).status).toBe(400);
  });
});

describe("health and unknown routes", () => {
  test("GET /health is ok", async () => {
    const { app } = makeApi();
    expect(await (await app.request("/health")).json()).toEqual({ ok: true });
  });

  test("an unknown route is a JSON 404 with a code, like every other error", async () => {
    const { app } = makeApi();
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: "NOT_FOUND" });
  });
});
