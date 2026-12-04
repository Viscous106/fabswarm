import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { JournalError, PrintJournal } from "../src/journal.ts";
import { Crash, CrashFs } from "./crash-fs.ts";

const PATH = "/data/mill.journal.json";
const PHOTO = `0x${"ab".repeat(32)}` as const;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "fabswarm-journal-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("PrintJournal: states", () => {
  test("a job goes started, then milled, then done (with the photo's hash); each is remembered with a time", () => {
    let t = 1000;
    const j = PrintJournal.open(null, { now: () => (t += 10) });
    expect(j.get(7)).toBeUndefined();
    j.started(7);
    expect(j.get(7)).toEqual({ state: "started", startedAt: 1010 });
    j.milled(7);
    expect(j.get(7)).toEqual({ state: "milled", startedAt: 1010, milledAt: 1020 });
    j.done(7, PHOTO);
    expect(j.get(7)).toEqual({ state: "done", startedAt: 1010, milledAt: 1020, doneAt: 1030, photoHash: PHOTO });
  });

  test("repeating the current state changes nothing (the machine may report the cut finished twice)", () => {
    const j = PrintJournal.open(null, { now: () => 5 });
    j.started(1);
    j.started(1);
    j.milled(1);
    j.milled(1);
    j.done(1, PHOTO);
    j.done(1, PHOTO);
    expect(j.get(1)).toMatchObject({ state: "done" });
  });

  test("states only move forward and never skip: a board cannot be milled that never started, or done that was not milled", () => {
    const j = PrintJournal.open(null);
    expect(() => j.milled(1)).toThrow(JournalError);
    expect(() => j.done(1, PHOTO)).toThrow(JournalError);
    j.started(1);
    expect(() => j.done(1, PHOTO)).toThrow(JournalError);
    j.milled(1);
    expect(() => j.started(1)).toThrow(JournalError);
    j.done(1, PHOTO);
    expect(() => j.milled(1)).toThrow(JournalError);
    expect(() => j.started(1)).toThrow(JournalError);
    expect(() => j.done(1, `0x${"cd".repeat(32)}`)).toThrow(JournalError); // a second, different photo is not the same job finishing
    expect(j.get(1)).toMatchObject({ photoHash: PHOTO });
  });

  test("a job id must be a positive safe integer", () => {
    const j = PrintJournal.open(null);
    for (const bad of [0, -1, 1.5, Number.NaN, 2 ** 60]) expect(() => j.started(bad)).toThrow(JournalError);
  });

  test("a photo hash must be a 32-byte hex hash", () => {
    const j = PrintJournal.open(null);
    j.started(1);
    j.milled(1);
    expect(() => j.done(1, "0x12" as never)).toThrow(JournalError);
  });

  test("get() hands out copies: changing one does not change the journal", () => {
    const j = PrintJournal.open(null);
    j.started(1);
    const e = j.get(1)!;
    (e as { state: string }).state = "done";
    expect(j.get(1)!.state).toBe("started");
  });
});

describe("PrintJournal: the file", () => {
  test("a journal that does not exist is created, empty and not yet scanned for older prints", async () => {
    const p = join(dir, "new", "deeper", "a.json"); // the data dir does not exist yet
    const j = PrintJournal.open(p);
    expect(j.legacyScanned).toBe(false);
    expect(j.get(1)).toBeUndefined();
    expect(JSON.parse(await readFile(p, "utf8"))).toEqual({ v: 1, legacyScanned: false, jobs: {} });
    if (process.platform !== "win32") expect((await stat(p)).mode & 0o777).toBe(0o600); // POSIX file modes only
  });

  test("everything written survives a restart (reopening the file)", () => {
    const p = join(dir, "persist.json");
    const a = PrintJournal.open(p, { now: () => 42 });
    a.started(3);
    a.milled(3);
    a.started(4);
    a.markLegacyScanned();
    a.done(3, PHOTO);
    const b = PrintJournal.open(p);
    expect(b.legacyScanned).toBe(true);
    expect(b.get(3)).toEqual({ state: "done", startedAt: 42, milledAt: 42, doneAt: 42, photoHash: PHOTO });
    expect(b.get(4)).toEqual({ state: "started", startedAt: 42 });
    expect(b.get(5)).toBeUndefined();
  });

  test.each([
    ["garbage", "{ nope"],
    ["an empty file (what an unsynced write leaves behind)", ""],
    ["the wrong version", JSON.stringify({ v: 2, legacyScanned: true, jobs: {} })],
    ["an unknown state", JSON.stringify({ v: 1, legacyScanned: true, jobs: { 1: { state: "cut", startedAt: 1 } } })],
    ["a done entry with no photo", JSON.stringify({ v: 1, legacyScanned: true, jobs: { 1: { state: "done", startedAt: 1, milledAt: 1, doneAt: 1 } } })],
    ["a milled entry with no milled time", JSON.stringify({ v: 1, legacyScanned: true, jobs: { 1: { state: "milled", startedAt: 1 } } })],
    ["a job id that is not a number", JSON.stringify({ v: 1, legacyScanned: true, jobs: { x: { state: "started", startedAt: 1 } } })],
    ["an extra field", JSON.stringify({ v: 1, legacyScanned: true, jobs: {}, extra: 1 })],
  ])("a journal file that is %s is refused loudly, never read as empty (an empty journal would say 'nothing was ever cut')", async (_n, content) => {
    const p = join(dir, `bad-${Math.random()}.json`);
    await writeFile(p, content);
    expect(() => PrintJournal.open(p)).toThrow(JournalError);
    expect(() => PrintJournal.open(p)).toThrow(/journal/i);
    expect(await readFile(p, "utf8")).toBe(content); // and it is left alone for the operator to look at
  });

  test("a leftover temp file from a crashed write is ignored, and overwritten by the next write", () => {
    const fs = new CrashFs();
    const first = PrintJournal.open(PATH, { fs });
    first.started(1);
    fs.plant(`${PATH}.tmp`, '{"v":1,"legacyScanned":fal'); // torn
    const j = PrintJournal.open(PATH, { fs });
    expect(j.get(1)).toMatchObject({ state: "started" });
    j.milled(1);
    expect(PrintJournal.open(PATH, { fs }).get(1)).toMatchObject({ state: "milled" });
  });

  test("a write that fails leaves the journal in memory as it was (it moves only once the file has), and the error reaches the caller", () => {
    const fs = new CrashFs();
    const j = PrintJournal.open(PATH, { fs });
    j.started(1);
    for (const failAt of [1, 2, 3, 4, 5, 6]) {
      fs.crashAfter(failAt);
      expect(() => j.milled(1)).toThrow(JournalError);
      expect(j.get(1)!.state).toBe("started");
    }
    // dies after the write, before anything is renamed: the file on disk is untouched too
    const fs2 = new CrashFs();
    const j2 = PrintJournal.open(PATH, { fs: fs2 });
    j2.started(1);
    fs2.crashAfter(2);
    expect(() => j2.milled(1)).toThrow(JournalError);
    fs2.powerCut("drop");
    expect(PrintJournal.open(PATH, { fs: fs2 }).get(1)!.state).toBe("started");
  });

  test("the write is temp file -> write -> fsync the FILE -> close -> rename over the journal -> fsync the DIRECTORY, in that order", () => {
    const fs = new CrashFs();
    const j = PrintJournal.open(PATH, { fs });
    fs.ops.length = 0;
    j.started(1);
    expect(fs.ops).toEqual([`open ${PATH}.tmp`, "write", "fsync", "close", `rename ${PATH}.tmp -> ${PATH}`, "fsyncDir"]);
  });
});

// The heart of it: kill the process after every single step of every write, cut the power in the two worst ways, reopen, and the
// journal must be either exactly the state before the write or exactly the state after it. Never empty, torn or invented.
describe("PrintJournal: crash points", () => {
  const steps = 6; // open, write, fsync, close, rename, fsyncDir
  const script: { name: string; run: (j: PrintJournal) => void; before: unknown; after: unknown }[] = [
    { name: "started", run: (j) => j.started(1), before: undefined, after: { state: "started", startedAt: 1 } },
    { name: "milled", run: (j) => j.milled(1), before: { state: "started", startedAt: 1 }, after: { state: "milled", startedAt: 1, milledAt: 1 } },
    { name: "done", run: (j) => j.done(1, PHOTO), before: { state: "milled", startedAt: 1, milledAt: 1 }, after: { state: "done", startedAt: 1, milledAt: 1, doneAt: 1, photoHash: PHOTO } },
  ];
  const prefix = (j: PrintJournal, upTo: number) => {
    if (upTo >= 1) j.started(1);
    if (upTo >= 2) j.milled(1);
  };

  for (const [index, step] of script.entries()) {
    for (const mode of ["drop", "keep-renames"] as const) {
      for (let crashAt = 1; crashAt <= steps; crashAt++) {
        test(`${step.name}: process dies after step ${crashAt} of ${steps}, power cut (${mode}) -> the journal is the old state or the new one, intact`, () => {
          const fs = new CrashFs();
          const j = PrintJournal.open(PATH, { fs, now: () => 1 });
          prefix(j, index);
          fs.crashAfter(crashAt);
          let died = false;
          try {
            step.run(j);
          } catch (e) {
            if (!(e instanceof JournalError) || !(e.cause instanceof Crash)) throw e;
            died = true;
          }
          expect(died).toBe(true); // even after the last step the process died right then
          fs.powerCut(mode);
          const back = PrintJournal.open(PATH, { fs, now: () => 1 }); // must not throw: never a corrupt journal
          const got = back.get(1);
          expect([step.before, step.after]).toContainEqual(got);
          // once the directory has been synced the write is durable, whatever the power does
          if (crashAt === steps) expect(got).toEqual(step.after);
          // before the rename nothing can have changed
          if (crashAt < 5) expect(got).toEqual(step.before);
        });
      }
    }
  }

  test("a write that completed is durable under a power cut, in both modes", () => {
    for (const mode of ["drop", "keep-renames"] as const) {
      const fs = new CrashFs();
      const j = PrintJournal.open(PATH, { fs, now: () => 1 });
      j.started(1);
      j.milled(1);
      fs.powerCut(mode);
      expect(PrintJournal.open(PATH, { fs }).get(1)).toMatchObject({ state: "milled" });
    }
  });

  test("the very first creation of the journal is atomic too: after any crash it is either missing (recreated empty) or complete", () => {
    for (let crashAt = 1; crashAt <= steps; crashAt++) {
      for (const mode of ["drop", "keep-renames"] as const) {
        const fs = new CrashFs();
        fs.crashAfter(crashAt);
        try {
          PrintJournal.open(PATH, { fs });
        } catch (e) {
          if (!(e instanceof JournalError) || !(e.cause instanceof Crash)) throw e;
        }
        fs.powerCut(mode);
        const j = PrintJournal.open(PATH, { fs });
        expect(j.get(1)).toBeUndefined();
      }
    }
  });
});

describe("PrintJournal: failed-before-motion and the operator's release (#25)", () => {
  test("only a started job can fail before motion; it keeps its code; it cannot move on until released", () => {
    let t = 0;
    const j = PrintJournal.open(null, { now: () => (t += 10) });
    expect(() => j.failedBeforeMotion(1, "UNSAFE_TOOLPATH")).toThrow(/not in the journal/);
    j.started(1);
    j.failedBeforeMotion(1, "UNSAFE_TOOLPATH");
    expect(j.get(1)).toEqual({ state: "failed-before-motion", startedAt: 10, failedAt: 20, error: "UNSAFE_TOOLPATH" });
    j.failedBeforeMotion(1, "UNSAFE_TOOLPATH"); // idempotent
    expect(() => j.milled(1)).toThrow(/release/);
    expect(() => j.started(1)).toThrow(/release/);
    expect(() => j.failedBeforeMotion(1, "lower case")).toThrow(/UPPER_CASE/);
    j.started(2);
    j.milled(2);
    expect(() => j.failedBeforeMotion(2, "X_Y")).toThrow(/only a started job/);
  });

  test("release needs the bed check, forgets started or failed-before-motion, and never a cut board", () => {
    const j = PrintJournal.open(null);
    j.started(1);
    j.failedBeforeMotion(1, "NOT_READY");
    expect(() => j.release(1, { bedChecked: false })).toThrow(/bed-checked/);
    expect(j.release(1, { bedChecked: true }).error).toBe("NOT_READY");
    expect(j.get(1)).toBeUndefined();
    j.started(1); // printable again
    j.started(2);
    expect(j.release(2, { bedChecked: true }).state).toBe("started");
    j.started(3);
    j.milled(3);
    expect(() => j.release(3, { bedChecked: true })).toThrow(/never released/);
    j.done(3, PHOTO);
    expect(() => j.release(3, { bedChecked: true })).toThrow(/never released/);
    expect(() => j.release(9, { bedChecked: true })).toThrow(/not in the print journal/);
  });

  test("the new state survives a reopen, and a file with a malformed failure is refused", async () => {
    const path = join(dir, "fbm.journal.json");
    const j = PrintJournal.open(path);
    j.started(4);
    j.failedBeforeMotion(4, "IO");
    expect(PrintJournal.open(path).get(4)).toMatchObject({ state: "failed-before-motion", error: "IO" });
    await writeFile(path, JSON.stringify({ v: 1, legacyScanned: true, jobs: { "4": { state: "failed-before-motion", startedAt: 1 } } }));
    expect(() => PrintJournal.open(path)).toThrow(JournalError);
    await writeFile(path, JSON.stringify({ v: 1, legacyScanned: true, jobs: { "4": { state: "started", startedAt: 1, error: "IO" } } }));
    expect(() => PrintJournal.open(path)).toThrow(JournalError);
  });
});
