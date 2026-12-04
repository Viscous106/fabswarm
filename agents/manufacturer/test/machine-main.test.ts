import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const KEY = `0x${"ab".repeat(32)}`;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "fabswarm-mfr-main-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function config(name: string, content: unknown): Promise<string> {
  const p = join(dir, name);
  await writeFile(p, typeof content === "string" ? content : JSON.stringify(content));
  return p;
}
const run = (configPath: string, extra: Record<string, string> = {}) =>
  spawnSync(process.execPath, [main, "--name", "mill.fabswarm.eth", "--machine", "grbl"], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PCBX_AGENT_KEY: KEY, PCBX_MACHINE_CONFIG: configPath, ...extra }, encoding: "utf8", timeout: 20_000,
  });

describe("main.ts --machine grbl refuses a bad machine config at startup, with a message and not a stack trace", () => {
  const refused = (r: ReturnType<typeof run>, ...messages: RegExp[]) => {
    expect(r.status).toBe(1);
    for (const m of messages) expect(r.stderr).toMatch(m);
    expect(r.stderr).not.toMatch(/at .*\.ts:\d+/);
    expect(r.stdout).not.toMatch(/listening/);
  };
  test("a config file that does not exist", async () => {
    const p = join(dir, "nope.json");
    refused(run(p), /cannot read the machine config/, new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });
  test("a config file that is not JSON", async () => refused(run(await config("garbage.json", "{ nope")), /not valid JSON/));
  test("no serial device", async () => refused(run(await config("nodev.json", {})), /serial\.device/));
  test("nonsense limits: reversed bed, a zero feed cap, a floor above the ceiling", async () => {
    const p = await config("limits.json", { serial: { device: "/dev/ttyUSB0" }, limits: { x: [100, 0], maxFeed: 0, zFloor: 50, zMax: 10 } });
    refused(run(p), /limits\.x/, /limits\.maxFeed/, /zFloor/);
  });
  test("a toolpath that would be refused at print time (cuts deeper than the floor)", async () => {
    refused(run(await config("deep.json", { serial: { device: "/dev/ttyUSB0" }, toolpath: { zwork: -1 } })), /zwork.*zFloor/);
  });
  test("an unknown key (a typo is not silently ignored)", async () => refused(run(await config("typo.json", { serial: { device: "/dev/ttyUSB0" }, limitz: {} })), /limitz|Unrecognized/i));
  test("the arm-file override does not rescue a bad config", async () => refused(run(await config("bad2.json", {}), { PCBX_ARMED_FILE: "/run/ARMED" }), /serial\.device/));
});

describe("main.ts --machine grbl with a good config", () => {
  test("starts with the machine unplugged: announces the real machine, the bed and the arm file, and listens", async () => {
    const p = await config("good.json", { serial: { device: "/dev/ttyUSB0" }, arm: { file: "./ARMED" } });
    const port = String(20000 + Math.floor(Math.random() * 30000));
    const child = spawn(process.execPath, [main, "--name", "mill.fabswarm.eth", "--machine", "grbl", "--port", port], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PCBX_AGENT_KEY: KEY, PCBX_MACHINE_CONFIG: p, PCBX_ARMED_FILE: "/run/fabswarm/ARMED", PCBX_API_URL: "http://127.0.0.1:9", PCBX_DATA_DIR: join(dir, "data") }, // the journal goes in the temp dir, not the user's state dir
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (b: Buffer) => (out += b.toString()));
    child.stderr.on("data", (b: Buffer) => (out += b.toString()));
    try {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`did not start:\n${out}`)), 15_000);
        const poll = setInterval(() => {
          if (/listening on/.test(out)) (clearTimeout(t), clearInterval(poll), resolve());
        }, 50);
        child.once("exit", (code) => (clearTimeout(t), clearInterval(poll), reject(new Error(`exited ${code}:\n${out}`))));
      });
    } finally {
      child.kill();
    }
    expect(out).toMatch(/REAL MACHINE \(grbl driver\) on \/dev\/ttyUSB0 @ 115200, operations back, bed X 0\.\.100 Y 0\.\.75 mm, arm file \/run\/fabswarm\/ARMED/);
    expect(out).not.toMatch(/CHEATING/);
    expect(out).not.toMatch(/REAL MACHINE: GRBL/); // the real machine is not assumed to be a GRBL mill
    expect(out).toContain(`print journal: ${join(dir, "data", "mill.fabswarm.eth.journal.json")}`);
  }, 30_000);
});

describe("main.ts --machine marlin (the Ender 3)", () => {
  const runAs = (kind: string, configPath: string) =>
    spawnSync(process.execPath, [main, "--name", "mill.fabswarm.eth", "--machine", kind], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PCBX_AGENT_KEY: KEY, PCBX_MACHINE_CONFIG: configPath, PCBX_DATA_DIR: join(dir, "data-marlin") }, encoding: "utf8", timeout: 20_000,
    });
  test("the flag and the config's firmware must agree, both ways", async () => {
    const grbl = await config("is-grbl.json", { serial: { device: "COM5" } });
    const r = runAs("marlin", grbl);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--machine marlin but .* says firmware "grbl"/);
    const marlin = await config("is-marlin.json", { firmware: "marlin", serial: { device: "COM5" }, marlin: { relay: { device: "COM6" } }, toolpath: { zsafe: 5 } });
    const r2 = runAs("grbl", marlin);
    expect(r2.status).toBe(1);
    expect(r2.stderr).toMatch(/--machine grbl but .* says firmware "marlin"/);
  });
  test("a Marlin config without the relay port, or with travel under 5 mm, is refused at startup", async () => {
    const r = runAs("marlin", await config("no-relay.json", { firmware: "marlin", serial: { device: "COM5" }, toolpath: { zsafe: 2 } }));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/marlin\.relay\.device/);
    expect(r.stderr).toMatch(/at least 5 mm/);
  });
});
