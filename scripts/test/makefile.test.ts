// The phase-1 make targets run under `env -u <every chain variable>` so a chain setting exported in the shell cannot reach them.
// This keeps that list complete: every PCBX_CHAIN_* (and the contract / mainnet switches) the source reads must be in it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const makefile = readFileSync(join(ROOT, "Makefile"), "utf8").replace(/\r\n/g, "\n");

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name === "dist" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name) && !/\.test\.[tj]sx?$/.test(name)) out.push(p);
  }
  return out;
}

const unset = (line: string) => new Set([...line.matchAll(/-u (\w+)/g)].map((m) => m[1]!));
const prefix = /^NOCHAIN := (env .*)$/m.exec(makefile)?.[1] ?? "";

describe("Makefile NOCHAIN", () => {
  test("is defined and used by demo, autopilot, autopilot-chain and web, not by the chain targets", () => {
    expect(prefix).toMatch(/^env -u /);
    const recipes = (target: string) => (new RegExp(`^${target}:.*\\n((?:\\t.*\\n?)+)`, "m").exec(makefile)?.[1] ?? "");
    for (const t of ["demo", "autopilot", "autopilot-chain", "web"]) expect(recipes(t), t).toContain("$(NOCHAIN)");
    for (const t of ["demo-chain", "demo-external"]) expect(recipes(t), t).not.toContain("$(NOCHAIN)");
  });

  test("unsets every chain variable the source reads", () => {
    const names = new Set<string>();
    for (const d of ["packages", "services", "agents", "scripts/src", "web/lib", "web/app"]) {
      for (const f of sources(join(ROOT, d))) {
        for (const m of readFileSync(f, "utf8").matchAll(/\b(PCBX_CHAIN(?:_[A-Z0-9]+)*|PCBX_JOBBOARD_ADDRESS|PCBX_ALLOW_MAINNET|PCBX_EXPLORER_TX_URL)\b/g)) names.add(m[1]!);
      }
    }
    expect(names.has("PCBX_CHAIN_RPC_URL")).toBe(true); // the scan found the source at all
    const missing = [...names].filter((n) => !unset(prefix).has(n)).sort();
    expect(missing).toEqual([]);
  });
});
