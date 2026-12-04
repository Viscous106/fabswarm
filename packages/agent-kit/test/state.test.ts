import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, tmpDir } from "./harness.ts";

// Record every rename together with what the destination held at that moment, to prove "write temp, then rename".
const renames = vi.hoisted(() => [] as { from: string; to: string; destBefore: string | null }[]);
const events = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const paths = new Map<number, string>();
  return {
    ...real,
    openSync: (path: string, ...rest: unknown[]) => {
      const fd = (real.openSync as (...a: unknown[]) => number)(path, ...rest);
      paths.set(fd, String(path));
      return fd;
    },
    fsyncSync: (fd: number) => {
      events.push(`fsync ${paths.get(fd) ?? fd}`);
      return real.fsyncSync(fd);
    },
    renameSync: (from: string, to: string) => {
      events.push(`rename ${to}`);
      renames.push({ from, to, destBefore: real.existsSync(to) ? real.readFileSync(to, "utf8") : null });
      return real.renameSync(from, to);
    },
  };
});
const { emptyState, kitHome, loadState, readLayout, saveLayout, saveState, StateCorruptError } = await import("../src/state.ts");

afterAll(cleanup);
beforeEach(() => void ((renames.length = 0), (events.length = 0)));

const H1 = `0x${"ab".repeat(32)}` as const;

describe("kitHome", () => {
  test("PCBX_KIT_HOME wins, otherwise ~/.fabswarm-kit", () => {
    expect(kitHome({ PCBX_KIT_HOME: "/x/y" })).toBe("/x/y");
    expect(kitHome({})).toMatch(/\.fabswarm-kit$/);
  });
});

describe("loadState / saveState", () => {
  test("no file yet is a fresh, empty state (and creates nothing)", () => {
    const home = join(tmpDir(), "fresh");
    expect(loadState(home)).toEqual(emptyState());
    expect(existsSync(home)).toBe(false);
  });

  test("round trip through $PCBX_KIT_HOME/state.json with the three documented fields", () => {
    const home = join(tmpDir(), "kit");
    const st = emptyState();
    st.paidJobs["print:1"] = { amount: 67_640_000, ref: "L-3", ts: 1, status: "paid" };
    st.spentByDay["2026-12-01"] = 67_640_000;
    st.salts["1"] = H1;
    saveState(home, st);
    const onDisk = JSON.parse(readFileSync(join(home, "state.json"), "utf8"));
    expect(Object.keys(onDisk).sort()).toEqual(["layouts", "paidJobs", "salts", "spentByDay"]);
    expect(loadState(home)).toEqual(st);
  });

  test("the write is atomic: a temp file is written and renamed over state.json, leaving no temp behind", () => {
    const home = tmpDir();
    const a = emptyState();
    a.salts["1"] = H1;
    saveState(home, a);
    const b = emptyState();
    b.salts["2"] = H1;
    saveState(home, b);
    expect(renames).toHaveLength(2);
    expect(renames[1]!.from).not.toBe(join(home, "state.json"));
    expect(renames[1]!.from).toMatch(/\.tmp$/);
    expect(renames[1]!.to).toBe(join(home, "state.json"));
    // when the rename happened the old, complete file was still in place: a crash before it loses nothing
    expect(JSON.parse(renames[1]!.destBefore!).salts).toEqual({ "1": H1 });
    expect(readdirSync(home)).toEqual(["state.json"]);
  });

  test("durable: the temp file is fsynced BEFORE the rename and the directory AFTER it", () => {
    const home = tmpDir();
    saveState(home, emptyState());
    const tmpSync = events.findIndex((e) => e.startsWith("fsync ") && e.endsWith(".tmp"));
    const rename = events.findIndex((e) => e === `rename ${join(home, "state.json")}`);
    const dirSync = events.findIndex((e) => e === `fsync ${home}`);
    expect(tmpSync).toBeGreaterThanOrEqual(0);
    expect(rename).toBeGreaterThan(tmpSync);
    expect(dirSync).toBeGreaterThan(rename);
  });

  test("an entry written by an older kit (no status) reads as paid", () => {
    const home = tmpDir();
    writeFileSync(join(home, "state.json"), JSON.stringify({ paidJobs: { "print:1": { amount: 5, ref: "L-1", ts: 1 } }, spentByDay: {}, salts: {}, layouts: {} }));
    expect(loadState(home).paidJobs["print:1"]).toEqual({ amount: 5, ref: "L-1", ts: 1, status: "paid" });
  });

  test("a payment entry carries its status, reference and the hash of the requirements it paid", () => {
    const home = tmpDir();
    const st = emptyState();
    st.paidJobs["print:2"] = { amount: 9, ref: "L-7", ts: 3, status: "pending-delivery", reqHash: H1, req: { amount: "9" }, note: "502" };
    saveState(home, st);
    expect(loadState(home)).toEqual(st);
    writeFileSync(join(home, "state.json"), JSON.stringify({ ...st, paidJobs: { "print:2": { amount: 9, ref: null, ts: 3, status: "bogus" } } }));
    expect(() => loadState(home)).toThrow(/corrupt/);
  });

  // POSIX permission bits do not exist on Windows (chmod only toggles read-only), so this is checked on POSIX only.
  test.skipIf(process.platform === "win32")("the state file is private (salts are secret until reveal)", () => {
    const home = tmpDir();
    saveState(home, emptyState());
    expect(statSyncMode(join(home, "state.json")) & 0o077).toBe(0);
  });

  test("a stale temp file from a crashed write is ignored", () => {
    const home = tmpDir();
    saveState(home, emptyState());
    writeFileSync(join(home, "state.json.999.deadbeef.tmp"), "{ half a wri");
    expect(loadState(home)).toEqual(emptyState());
    const st = emptyState();
    st.salts["3"] = H1;
    saveState(home, st);
    expect(loadState(home).salts).toEqual({ "3": H1 });
  });
});

// Decision (also in state.ts): a corrupt state file is an ERROR the user sees, never a silent reset. Resetting would
// forget paidJobs, which is exactly what stops the agent paying the same print twice.
describe("a corrupt state file", () => {
  const bad: [string, string][] = [
    ["not JSON", "{ nope"],
    ["truncated", '{"paidJobs":{"print:1":{"amount":5,"ref":null,"ts":1}},"spentByDay":{'],
    ["empty file", ""],
    ["wrong shape", '{"paidJobs":[],"spentByDay":{},"salts":{},"layouts":{}}'],
    ["a salt that is not 32 bytes", '{"paidJobs":{},"spentByDay":{},"salts":{"1":"0x12"},"layouts":{}}'],
    ["a negative amount", '{"paidJobs":{},"spentByDay":{"2026-12-01":-5},"salts":{},"layouts":{}}'],
    ["an unknown field", '{"paidJobs":{},"spentByDay":{},"salts":{},"layouts":{},"extra":1}'],
    ["JSON null", "null"],
  ];
  for (const [name, text] of bad) {
    test(`${name}: throws StateCorruptError naming the file, and leaves the bytes untouched`, () => {
      const home = tmpDir();
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "state.json"), text);
      let err: unknown;
      try {
        loadState(home);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(StateCorruptError);
      expect((err as Error).message).toMatch(/corrupt/);
      expect((err as Error).message).toContain(join(home, "state.json"));
      expect(readFileSync(join(home, "state.json"), "utf8")).toBe(text);
    });
  }
});

describe("layout copies", () => {
  test("a layout is stored by its hash, read back, and a swapped file is refused", () => {
    const home = tmpDir();
    const bytes = new TextEncoder().encode("(kicad_pcb)");
    saveLayout(home, H1, bytes);
    expect(Array.from(readLayout(home, H1))).toEqual(Array.from(bytes));
    expect(readdirSync(join(home, "layouts"))).toEqual([`${H1}.kicad_pcb`]);
    expect(() => readLayout(home, `0x${"cd".repeat(32)}`)).toThrow(/no stored layout/);
  });
});

import { statSync } from "node:fs";
function statSyncMode(p: string): number {
  return statSync(p).mode;
}
