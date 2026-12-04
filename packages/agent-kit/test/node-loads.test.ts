import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";

// vitest compiles TypeScript itself, so it accepts syntax Node's own type stripping rejects (enums, parameter
// properties, namespaces). The kit runs under plain `node`, so load each module there.
const src = fileURLToPath(new URL("../src/", import.meta.url));

describe("every module loads under plain Node (type stripping)", () => {
  for (const f of readdirSync(src).filter((n) => n.endsWith(".ts") && n !== "main.ts")) {
    test(f, () => {
      expect(() => execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(src + f).href)})`], { stdio: "pipe" })).not.toThrow();
    });
  }
});

describe("main.ts", () => {
  test("starts under plain Node and refuses a missing key with a message, not a stack trace", () => {
    const r = spawnSync(process.execPath, [src + "main.ts"], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/PCBX_AGENT_KEY/);
    expect(r.stderr).not.toMatch(/at .*\.ts:\d+/);
  });

  test("refuses a malformed PCBX_BUDGET with a message", () => {
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PCBX_AGENT_KEY: `0x${"11".repeat(32)}`, PCBX_BUDGET: "{ nope" };
    const r = spawnSync(process.execPath, [src + "main.ts"], { env, encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/PCBX_BUDGET/);
    expect(r.stderr).not.toMatch(/at .*\.ts:\d+/);
  });
});
