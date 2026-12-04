import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { hashBytes, type FilesPort, type Hex } from "@fabswarm/core";
import { commandCapture, PhotoError, takePhoto } from "../src/photo.ts";
import type { CommandRunner } from "../src/toolpath.ts";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
function memoryFiles(over: { lie?: boolean } = {}) {
  const store = new Map<Hex, Uint8Array>();
  const puts: Uint8Array[] = [];
  const files: FilesPort = {
    async put(bytes) {
      puts.push(bytes);
      const h = over.lie ? (`0x${"00".repeat(32)}` as Hex) : hashBytes(bytes);
      store.set(h, bytes);
      return h;
    },
    async get(h) {
      const b = store.get(h);
      if (!b) throw new Error("not found");
      return b;
    },
  };
  return { files, store, puts };
}

describe("takePhoto", () => {
  test("stores the exact bytes through the files port and returns their hash", async () => {
    const { files, puts } = memoryFiles();
    const h = await takePhoto(async () => JPEG, files);
    expect(h).toBe(hashBytes(JPEG));
    expect(puts).toEqual([JPEG]);
    expect(await takePhoto(async () => PNG, files)).toBe(hashBytes(PNG));
  });
  test.each([
    ["an empty capture", new Uint8Array(), /empty/],
    ["something that is not an image", new TextEncoder().encode("hello world, not a picture"), /JPEG or PNG/],
    ["a truncated header", new Uint8Array([0xff, 0xd8]), /JPEG or PNG/],
    ["an enormous file", Object.assign(new Uint8Array(11 * 1024 * 1024), { 0: 0xff, 1: 0xd8, 2: 0xff }), /too large/],
  ])("refuses %s, and stores nothing", async (_n, bytes, msg) => {
    const { files, puts } = memoryFiles();
    const err = await takePhoto(async () => bytes, files).catch((e) => e);
    expect(err).toBeInstanceOf(PhotoError);
    expect(err.message).toMatch(msg);
    expect(puts).toEqual([]);
  });
  test("a capture that fails is a PhotoError carrying the cause", async () => {
    const err = await takePhoto(async () => { throw new Error("no camera"); }, memoryFiles().files).catch((e) => e);
    expect(err).toBeInstanceOf(PhotoError);
    expect(err.message).toMatch(/no camera/);
  });
  test("a files port that returns the wrong hash is caught", async () => {
    const err = await takePhoto(async () => JPEG, memoryFiles({ lie: true }).files).catch((e) => e);
    expect(err).toBeInstanceOf(PhotoError);
    expect(err.message).toMatch(/hash/);
  });
  test("a files port that throws is a PhotoError", async () => {
    const files: FilesPort = { put: async () => { throw new Error("disk full"); }, get: async () => new Uint8Array() };
    expect((await takePhoto(async () => JPEG, files).catch((e) => e)).message).toMatch(/disk full/);
  });
});

describe("commandCapture (ffmpeg / fswebcam through an injected runner)", () => {
  const base = async () => mkdtemp(join(tmpdir(), "fabswarm-photo-test-"));
  test("substitutes {out}, runs the command, reads the file and cleans up", async () => {
    const dir = await base();
    try {
      const calls: { cmd: string; args: string[] }[] = [];
      const runner: CommandRunner = async (cmd, args) => {
        calls.push({ cmd, args });
        await writeFile(args.find((a) => a.endsWith(".jpg"))!, JPEG);
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      };
      const cap = commandCapture(runner, { command: "fswebcam", args: ["-r", "1280x720", "--jpeg", "90", "{out}"], timeoutMs: 1000 }, { workDir: dir });
      expect(await cap()).toEqual(JPEG);
      expect(calls[0]!.cmd).toBe("fswebcam");
      expect(calls[0]!.args.slice(0, 4)).toEqual(["-r", "1280x720", "--jpeg", "90"]);
      expect(calls[0]!.args[4]!.startsWith(dir)).toBe(true);
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  test("requires an {out} placeholder", () => {
    const runner: CommandRunner = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false });
    expect(() => commandCapture(runner, { command: "fswebcam", args: ["-r", "1"], timeoutMs: 1 })).toThrow(/\{out\}/);
  });
  test("a failing, timing out or silent command is a PhotoError", async () => {
    const dir = await base();
    try {
      const mk = (r: { code: number | null; stderr?: string; timedOut?: boolean }, write = false): CommandRunner => async (_c, args) => {
        if (write) await writeFile(args[0]!, new Uint8Array());
        return { code: r.code, stdout: "", stderr: r.stderr ?? "", timedOut: r.timedOut ?? false };
      };
      const cfg = { command: "ffmpeg", args: ["{out}"], timeoutMs: 1000 };
      expect((await commandCapture(mk({ code: 1, stderr: "no such device /dev/video0" }), cfg, { workDir: dir })().catch((e) => e)).message).toMatch(/no such device/);
      expect((await commandCapture(mk({ code: null, timedOut: true }), cfg, { workDir: dir })().catch((e) => e)).message).toMatch(/timed out/);
      expect((await commandCapture(mk({ code: 0 }), cfg, { workDir: dir })().catch((e) => e)).message).toMatch(/no image/);
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
