import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { StateCorruptError } from "../src/state.ts";
import { createCtx, fetchOf, lowerAddress } from "../src/ctx.ts";
import { cleanup, KEY_CLIENT, setup, tmpDir } from "./harness.ts";

afterAll(cleanup);

describe("createCtx", () => {
  test("the account is derived from the key and the board address is its lowercased form", async () => {
    const s = await setup();
    expect(s.client.account.address).not.toBe(s.client.account.address.toLowerCase()); // a checksummed address, so the lowercasing matters
    expect(lowerAddress(s.client)).toBe(s.client.account.address.toLowerCase());
  });

  test("ports use the injected fetch, and the budget persists under the given home", async () => {
    const s = await setup();
    const seen: string[] = [];
    const c = createCtx({
      apiUrl: "http://api.test", key: KEY_CLIENT, home: tmpDir(),
      fetch: ((u: string, i?: RequestInit) => (seen.push(String(u)), s.fetch(u, i))) as typeof fetch, now: () => 1000,
    });
    expect(await c.ports.registry.getText("fabswarm.eth", "eth.fabswarm.manufacturers")).toContain("mill.fabswarm.eth");
    expect(seen).toEqual([expect.stringContaining("http://api.test/registry/")]);
    expect(c.budget.fault).toBeNull();
  });

  test("with an API token, the files port and the quote log carry the bearer to the API and nowhere else; reads do not", async () => {
    const seen: { url: string; method: string; auth: string | null }[] = [];
    const rec = (async (u: string | URL | Request, i?: RequestInit) => {
      seen.push({ url: String(u), method: i?.method ?? "GET", auth: new Headers(i?.headers).get("authorization") });
      return new Response(JSON.stringify({ hash: "0x" + "0".repeat(64) }));
    }) as typeof fetch;
    const token = "k".repeat(24);
    const c = createCtx({ apiUrl: "https://api.test", key: KEY_CLIENT, home: tmpDir(), fetch: rec, apiToken: token, now: () => 1000 });
    await c.ports.files.put(new Uint8Array([1, 2, 3]));
    await fetchOf(c)("https://api.test/logs/quote", { method: "POST", body: "{}" });
    await fetchOf(c)("http://localhost:8791/print", { method: "POST", body: "{}" });
    await fetchOf(c)("https://api.test/jobs");
    expect(seen.map((s) => [s.method, s.url, s.auth])).toEqual([
      ["POST", "https://api.test/files", `Bearer ${token}`],
      ["POST", "https://api.test/logs/quote", `Bearer ${token}`],
      ["POST", "http://localhost:8791/print", null],
      ["GET", "https://api.test/jobs", null],
    ]);
  });

  test("the token also comes from PCBX_API_TOKEN, and without one nothing is added", async () => {
    const seen: (string | null)[] = [];
    const rec = (async (_u: string | URL | Request, i?: RequestInit) => (seen.push(new Headers(i?.headers).get("authorization")), new Response("{}"))) as typeof fetch;
    const before = process.env.PCBX_API_TOKEN;
    try {
      process.env.PCBX_API_TOKEN = "e".repeat(24);
      await fetchOf(createCtx({ apiUrl: "https://api.test", key: KEY_CLIENT, home: tmpDir(), fetch: rec }))("https://api.test/files", { method: "POST", body: "x" });
      delete process.env.PCBX_API_TOKEN;
      await fetchOf(createCtx({ apiUrl: "https://api.test", key: KEY_CLIENT, home: tmpDir(), fetch: rec }))("https://api.test/files", { method: "POST", body: "x" });
    } finally {
      if (before === undefined) delete process.env.PCBX_API_TOKEN;
      else process.env.PCBX_API_TOKEN = before;
    }
    expect(seen).toEqual([`Bearer ${"e".repeat(24)}`, null]);
  });

  test("a bad key is refused with a message", () => {
    expect(() => createCtx({ apiUrl: "http://x", key: "0x12" as `0x${string}`, home: tmpDir() })).toThrow(/PCBX_AGENT_KEY/);
  });

  test("a corrupt state file does not throw: the ctx is built with a budget that refuses and shows the error", () => {
    const home = tmpDir();
    writeFileSync(join(home, "state.json"), "{ nope");
    const c = createCtx({ apiUrl: "http://x", key: KEY_CLIENT, home });
    expect(c.budget.fault).toBeInstanceOf(StateCorruptError);
    expect(() => c.budget.check(1, 1)).toThrow(/corrupt/);
  });
});
