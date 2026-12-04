import { mkdtemp, rm, utimes, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ArmError, ArmSwitch, type ArmFs } from "../src/arm.ts";

// A fake clock and a fake filesystem: the file's mtime is whatever the test says.
function fake(initial: { mtimeMs: number; isFile?: boolean } | null = null) {
  const s = { now: 1_000_000, file: initial as { mtimeMs: number; isFile?: boolean } | null, statError: null as Error | null, sleeps: [] as number[] };
  const fs: ArmFs = {
    async stat() {
      if (s.statError) throw s.statError;
      return s.file ? { mtimeMs: s.file.mtimeMs, isFile: s.file.isFile ?? true } : null;
    },
  };
  const sw = (o: Partial<ConstructorParameters<typeof ArmSwitch>[0]> = {}) =>
    new ArmSwitch({ path: "./ARMED", maxAgeMs: 30_000, fs, now: () => s.now, sleep: async (ms) => { s.sleeps.push(ms); s.now += ms; }, ...o });
  return { s, sw };
}

describe("check", () => {
  test("a missing file is disarmed", async () => {
    const { sw } = fake(null);
    expect(await sw().check()).toEqual({ armed: false, reason: "missing", ageMs: null });
  });
  test("a fresh file is armed; the window is inclusive", async () => {
    const { s, sw } = fake({ mtimeMs: 1_000_000 - 30_000 });
    expect(await sw().check()).toMatchObject({ armed: true, reason: "armed", ageMs: 30_000 });
    s.now += 1;
    expect(await sw().check()).toMatchObject({ armed: false, reason: "stale", ageMs: 30_001 });
  });
  test("a forgotten file goes stale", async () => {
    const { s, sw } = fake({ mtimeMs: 1_000_000 });
    const a = sw();
    expect((await a.check()).armed).toBe(true);
    s.now += 31_000;
    expect((await a.check()).armed).toBe(false);
  });
  test("touching it again re-arms", async () => {
    const { s, sw } = fake({ mtimeMs: 1_000_000 });
    s.now += 60_000;
    expect((await sw().check()).armed).toBe(false);
    s.file = { mtimeMs: s.now };
    expect((await sw().check()).armed).toBe(true);
  });
  test("a file dated in the future (clock skew, or a trick) is not armed, beyond a small tolerance", async () => {
    const { s, sw } = fake({ mtimeMs: 1_000_000 + 3_000 });
    expect((await sw().check()).armed).toBe(true); // 3 s of skew is tolerated
    s.file = { mtimeMs: 1_000_000 + 60_000 };
    expect(await sw().check()).toMatchObject({ armed: false, reason: "future" });
  });
  test("a directory called ARMED does not arm", async () => {
    const { sw } = fake({ mtimeMs: 1_000_000, isFile: false });
    expect(await sw().check()).toMatchObject({ armed: false, reason: "not-a-file" });
  });
  test("a filesystem error means disarmed, never armed, and never throws", async () => {
    const { s, sw } = fake({ mtimeMs: 1_000_000 });
    s.statError = Object.assign(new Error("EACCES"), { code: "EACCES" });
    expect(await sw().check()).toMatchObject({ armed: false, reason: "unreadable" });
  });
  test("nonsense configuration is refused", () => {
    const { sw } = fake();
    for (const maxAgeMs of [0, -1, NaN, Infinity]) expect(() => sw({ maxAgeMs })).toThrow(RangeError);
    expect(() => sw({ path: "" })).toThrow(RangeError);
  });
});

describe("waitUntilArmed", () => {
  test("returns at once when already armed", async () => {
    const { s, sw } = fake({ mtimeMs: 1_000_000 });
    await sw().waitUntilArmed();
    expect(s.sleeps).toEqual([]);
  });
  test("polls until the file appears", async () => {
    const { s, sw } = fake(null);
    const a = sw({ sleep: async (ms) => { s.now += ms; if (s.now > 1_003_000) s.file = { mtimeMs: s.now }; } });
    await a.waitUntilArmed({ pollMs: 1000 });
    expect((await a.check()).armed).toBe(true);
  });
  test("gives up after the timeout with a message that says what to do", async () => {
    const { sw } = fake(null);
    const err = await sw().waitUntilArmed({ pollMs: 1000, timeoutMs: 5000 }).catch((e) => e);
    expect(err).toBeInstanceOf(ArmError);
    expect(err.message).toMatch(/touch .*ARMED/);
  });
  test("requireDisarmFirst: an arm file that never lapses does not count (a tool change needs a fresh arm)", async () => {
    const { s, sw } = fake({ mtimeMs: 1_000_000 });
    const a = sw({ sleep: async (ms) => { s.now += ms; s.file = { mtimeMs: s.now }; } }); // someone keeps touching it
    const err = await a.waitUntilArmed({ requireDisarmFirst: true, pollMs: 1000, timeoutMs: 10_000 }).catch((e) => e);
    expect(err).toBeInstanceOf(ArmError);
    expect(err.message).toMatch(/disarm/i);
  });
  test("requireDisarmFirst: lapse, then re-arm, passes", async () => {
    const { s, sw } = fake({ mtimeMs: 1_000_000 });
    let tick = 0;
    const a = sw({
      sleep: async (ms) => {
        s.now += ms;
        tick++;
        if (tick === 40) s.file = { mtimeMs: s.now }; // re-armed after the old file went stale
      },
    });
    await a.waitUntilArmed({ requireDisarmFirst: true, pollMs: 1000, timeoutMs: 120_000 });
    expect(tick).toBeGreaterThanOrEqual(40);
    expect((await a.check()).armed).toBe(true);
  });
});

describe("against the real filesystem", () => {
  test("a file touched now is armed; the same file back-dated is not; a missing one is not", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fabswarm-arm-"));
    try {
      const path = join(dir, "ARMED");
      const a = new ArmSwitch({ path, maxAgeMs: 30_000 });
      expect((await a.check()).reason).toBe("missing");
      await writeFile(path, "");
      expect((await a.check()).armed).toBe(true);
      const old = new Date(Date.now() - 120_000);
      await utimes(path, old, old);
      expect((await a.check()).reason).toBe("stale");
      await mkdir(join(dir, "DIR"));
      expect((await new ArmSwitch({ path: join(dir, "DIR"), maxAgeMs: 30_000 }).check()).reason).toBe("not-a-file");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
