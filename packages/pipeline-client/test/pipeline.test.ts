import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { dockerArgs, runPipeline } from "../src/index.ts";

const fake = [process.execPath, fileURLToPath(new URL("./fake-docker.mjs", import.meta.url))];
const base = { mounts: [], user: "1:1", image: "img", name: "pcbx-test" };

describe("dockerArgs", () => {
  test("defaults: a name, no network, cpu/memory/pid limits, no capabilities, the caller's user, read-only mounts, the dev image", () => {
    const args = dockerArgs(["verify", "--layout", "/work/b.kicad_pcb"], {
      mounts: [{ host: "/tmp/j", container: "/work", readOnly: true }], user: "1000:100", image: "pcbx-pipeline:dev", name: "pcbx-test",
    });
    expect(args).toEqual([
      "run", "--rm", "--name", "pcbx-test", "--network", "none", "--cpus", "2", "--memory", "2g", "--pids-limit", "256",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:100",
      "-v", "/tmp/j:/work:ro", "pcbx-pipeline:dev", "verify", "--layout", "/work/b.kicad_pcb",
    ]);
  });

  test("a writable mount and bridge networking when asked", () => {
    const args = dockerArgs(["version"], { ...base, mounts: [{ host: "/out", container: "/out" }], network: "bridge" });
    expect(args).toContain("/out:/out");
    expect(args.slice(args.indexOf("--network"), args.indexOf("--network") + 2)).toEqual(["--network", "bridge"]);
  });

  test("the image comes from PCBX_PIPELINE_IMAGE when not given", () => {
    const before = process.env.PCBX_PIPELINE_IMAGE;
    process.env.PCBX_PIPELINE_IMAGE = "ghcr.io/x/pcbx@sha256:abc";
    try {
      expect(dockerArgs(["version"], { mounts: [], user: "1:1", name: "pcbx-test" })).toContain("ghcr.io/x/pcbx@sha256:abc");
    } finally {
      if (before === undefined) delete process.env.PCBX_PIPELINE_IMAGE;
      else process.env.PCBX_PIPELINE_IMAGE = before;
    }
  });

  test("a fresh unique container name when none is given, so a timeout can kill the right container", () => {
    const name = (a: string[]) => a[a.indexOf("--name") + 1]!;
    const n1 = name(dockerArgs([], { mounts: [], user: "1:1", image: "i" }));
    const n2 = name(dockerArgs([], { mounts: [], user: "1:1", image: "i" }));
    expect(n1).toMatch(/^pcbx-[0-9a-f]{12}$/);
    expect(n1).not.toBe(n2);
  });

  test("rejects a mount path containing a colon, which would corrupt the -v spec", () => {
    expect(() => dockerArgs([], { ...base, mounts: [{ host: "/a:b", container: "/w" }] })).toThrow(/colon/);
  });

  test("rejects a relative host path, which docker would silently treat as a named volume", () => {
    expect(() => dockerArgs([], { ...base, mounts: [{ host: "work", container: "/w" }] })).toThrow(/absolute/);
  });
});

describe("runPipeline", () => {
  test("returns the exit code, stdout as bytes and stderr as text", async () => {
    const r = await runPipeline(["version"], { ...base, bin: fake, env: { FAKE_STDERR: "warn", FAKE_EXIT: "3" } });
    expect(r.code).toBe(3);
    expect(JSON.parse(Buffer.from(r.stdout).toString())).toContain("version");
    expect(r.stderr).toBe("warn");
    expect(r.timedOut).toBe(false);
  });

  test("on timeout it kills the container by name, not just the docker client, and reports timedOut", async () => {
    const log = join(mkdtempSync(join(tmpdir(), "pcbx-")), "docker.log");
    const r = await runPipeline(["route"], { ...base, bin: fake, env: { FAKE_SLEEP_MS: "5000", FAKE_LOG: log }, timeoutMs: 200 });
    expect(r.timedOut).toBe(true);
    expect(r.code).not.toBe(0);
    const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
    expect(calls[0]![0]).toBe("run");
    expect(calls[1]).toEqual(["kill", "pcbx-test"]);
  });

  test.skipIf(!process.env.PCBX_DOCKER)("the real image reports KiCad 10 (needs PCBX_DOCKER=1 and the H1 image)", async () => {
    const r = await runPipeline(["version"], { mounts: [] });
    expect(r.code).toBe(0);
    expect(JSON.parse(Buffer.from(r.stdout).toString()).kicad).toMatch(/^10\.0/);
  });
});
