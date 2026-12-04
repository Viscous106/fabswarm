import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { StateCorruptError } from "../src/state.ts";
import { createCtx, lowerAddress } from "../src/ctx.ts";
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
