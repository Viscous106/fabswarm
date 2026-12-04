import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { GrblController } from "../src/grbl.ts";
import { openSerialTransport } from "../src/serial.ts";

// The real serial adapter, against (a) a device that does not exist and (b) a pseudo-terminal with a tiny scripted "GRBL" on the
// other end (python3 + /dev/ptmx). This proves the byte path of the adapter and the streamer through a real tty. It does NOT prove
// anything about a real USB-serial chip or a real GRBL board.
const havePython = spawnSync("python3", ["-c", "import pty, os; pty.openpty()"]).status === 0;

const SCRIPT = `
import os, pty, tty
m, s = pty.openpty()
tty.setraw(s)
print(os.ttyname(s), flush=True)
log = open(os.environ["PTY_LOG"], "wb", buffering=0)
buf = b""
while True:
    d = os.read(m, 4096)
    if not d:
        break
    log.write(d)
    for b in d:
        c = bytes([b])
        if c == b"\\x18":
            os.write(m, b"\\r\\nGrbl 1.1h ['$' for help]\\r\\n")
        elif c == b"?":
            os.write(m, b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>\\r\\n")
        elif c == b"\\n":
            os.write(m, b"ok\\r\\n")
`;

let child: ChildProcess | undefined;
let dir: string | undefined;
afterEach(async () => {
  child?.kill();
  child = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("openSerialTransport", () => {
  test("a device that does not exist is a clear error, not a hang", async () => {
    const err = await openSerialTransport("/dev/ttyDOESNOTEXIST9", 115200).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/cannot open \/dev\/ttyDOESNOTEXIST9/);
  });

  test.skipIf(!havePython)("streams a program through a real tty, byte for byte, realtime commands included", async () => {
    dir = await mkdtemp(join(tmpdir(), "fabswarm-pty-"));
    const script = join(dir, "fake_grbl.py");
    const logPath = join(dir, "rx.log");
    await writeFile(script, SCRIPT);
    child = spawn("python3", ["-I", script], { env: { PATH: process.env.PATH ?? "", PTY_LOG: logPath }, stdio: ["ignore", "pipe", "inherit"] });
    const device = await new Promise<string>((resolve, reject) => {
      child!.stdout!.once("data", (b: Buffer) => resolve(b.toString().trim()));
      child!.once("error", reject);
      setTimeout(() => reject(new Error("pty helper did not start")), 5000);
    });
    const t = await openSerialTransport(device, 115200);
    const ctl = new GrblController(t, { statusIntervalMs: 0, finishPollMs: 5, silenceTimeoutMs: 3000, connectTimeoutMs: 3000 });
    expect(await ctl.connect()).toEqual({ version: "1.1h" });
    const r = await ctl.stream(["G21", "G90", "G1 X1 Y2 F100"]);
    expect(r.acked).toBe(3);
    await ctl.close();
    await new Promise((r) => setTimeout(r, 100));
    const { readFileSync } = await import("node:fs");
    const rx = readFileSync(logPath, "latin1");
    expect(rx.startsWith("\x18")).toBe(true); // the soft reset, as a single raw byte
    expect(rx).toContain("G21\nG90\nG1 X1 Y2 F100\n");
    expect(rx.endsWith("M5\n")).toBe(true);
  }, 15_000);
});
