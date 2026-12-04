import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { dockerArgs, isHostAbsolute, runPipeline } from "../src/index.ts";

const fake = [process.execPath, fileURLToPath(new URL("./fake-docker.mjs", import.meta.url))];
const base = { mounts: [], user: "1:1", image: "img", name: "fabswarm-test" };

describe("dockerArgs", () => {
  test("defaults: a name, no network, cpu/memory/pid limits, no capabilities, the caller's user, read-only mounts, the dev image", () => {
    const args = dockerArgs(["verify", "--layout", "/work/b.kicad_pcb"], {
      mounts: [{ host: "/tmp/j", container: "/work", readOnly: true }], user: "1000:100", image: "fabswarm-pipeline:dev", name: "fabswarm-test",
    });
    expect(args).toEqual([
      "run", "--rm", "--name", "fabswarm-test", "--network", "none", "--cpus", "2", "--memory", "2g", "--pids-limit", "256",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:100",
      "--mount", "type=bind,source=/tmp/j,target=/work,readonly", "fabswarm-pipeline:dev", "verify", "--layout", "/work/b.kicad_pcb",
    ]);
  });

  test("a writable mount and bridge networking when asked", () => {
    const args = dockerArgs(["version"], { ...base, mounts: [{ host: "/out", container: "/out" }], network: "bridge" });
    expect(args).toContain("type=bind,source=/out,target=/out");
    expect(args.slice(args.indexOf("--network"), args.indexOf("--network") + 2)).toEqual(["--network", "bridge"]);
  });

  test("the image comes from PCBX_PIPELINE_IMAGE when not given", () => {
    const before = process.env.PCBX_PIPELINE_IMAGE;
    process.env.PCBX_PIPELINE_IMAGE = "ghcr.io/x/fabswarm@sha256:abc";
    try {
      expect(dockerArgs(["version"], { mounts: [], user: "1:1", name: "fabswarm-test" })).toContain("ghcr.io/x/fabswarm@sha256:abc");
    } finally {
      if (before === undefined) delete process.env.PCBX_PIPELINE_IMAGE;
      else process.env.PCBX_PIPELINE_IMAGE = before;
    }
  });

  test("a fresh unique container name when none is given, so a timeout can kill the right container", () => {
    const name = (a: string[]) => a[a.indexOf("--name") + 1]!;
    const n1 = name(dockerArgs([], { mounts: [], user: "1:1", image: "i" }));
    const n2 = name(dockerArgs([], { mounts: [], user: "1:1", image: "i" }));
    expect(n1).toMatch(/^fabswarm-[0-9a-f]{12}$/);
    expect(n1).not.toBe(n2);
  });

  test("rejects a relative host path, which docker would silently treat as a named volume", () => {
    expect(() => dockerArgs([], { ...base, mounts: [{ host: "work", container: "/w" }] })).toThrow(/absolute/);
    expect(() => dockerArgs([], { ...base, mounts: [{ host: "./work", container: "/w" }] })).toThrow(/absolute/);
    expect(() => dockerArgs([], { ...base, mounts: [{ host: "C:work", container: "/w" }] })).toThrow(/absolute/); // drive-relative
  });
});

// Docker's `-v host:container[:ro]` splits on colons, so a Windows host path (C:\...) cannot be told from the
// separator. The runner therefore uses `--mount type=bind,source=,target=[,readonly]`, whose only separators are
// the comma and the `=` after a key, and passes host paths through untouched on every platform.
describe("dockerArgs mounts (--mount, never -v)", () => {
  const mountsOf = (mounts: { host: string; container: string; readOnly?: boolean }[]) => {
    const args = dockerArgs(["version"], { ...base, mounts });
    const found: string[] = [];
    args.forEach((a, i) => {
      if (a === "--mount") found.push(args[i + 1]!);
    });
    expect(args).not.toContain("-v");
    expect(args).not.toContain("--volume");
    return found;
  };

  test("each mount is its own --mount option followed by one argument, in order", () => {
    const args = dockerArgs(["x"], { ...base, mounts: [{ host: "/in", container: "/in", readOnly: true }, { host: "/out", container: "/out" }] });
    const i = args.indexOf("--mount");
    expect(args.slice(i, i + 4)).toEqual(["--mount", "type=bind,source=/in,target=/in,readonly", "--mount", "type=bind,source=/out,target=/out"]);
    expect(args.slice(i + 4)).toEqual(["img", "x"]);
  });

  test("read-only mounts carry the readonly flag, read-write mounts carry none", () => {
    expect(mountsOf([{ host: "/a", container: "/a", readOnly: true }])).toEqual(["type=bind,source=/a,target=/a,readonly"]);
    expect(mountsOf([{ host: "/a", container: "/a", readOnly: false }])).toEqual(["type=bind,source=/a,target=/a"]);
    expect(mountsOf([{ host: "/a", container: "/a" }])).toEqual(["type=bind,source=/a,target=/a"]);
  });

  test("a Windows drive path with backslashes goes to docker unchanged, drive letter and all", () => {
    expect(mountsOf([{ host: "C:\\Users\\x\\work", container: "/work" }])).toEqual(["type=bind,source=C:\\Users\\x\\work,target=/work"]);
    expect(mountsOf([{ host: "C:\\Users\\x\\work\\in", container: "/in", readOnly: true }])).toEqual([
      "type=bind,source=C:\\Users\\x\\work\\in,target=/in,readonly",
    ]);
  });

  test("a Windows drive path with forward slashes goes to docker unchanged (not rewritten to /c/...)", () => {
    expect(mountsOf([{ host: "C:/Users/x/work", container: "/work" }])).toEqual(["type=bind,source=C:/Users/x/work,target=/work"]);
    expect(mountsOf([{ host: "d:/work", container: "/work" }])).toEqual(["type=bind,source=d:/work,target=/work"]);
  });

  test("a UNC path goes to docker unchanged", () => {
    expect(mountsOf([{ host: "\\\\server\\share\\jobs", container: "/work" }])).toEqual(["type=bind,source=\\\\server\\share\\jobs,target=/work"]);
  });

  test("paths with spaces and other shell-looking characters stay one argument, with no quoting added", () => {
    const m = mountsOf([
      { host: "/home/a b/my jobs", container: "/work" },
      { host: "C:\\Users\\Some One\\a b", container: "/in", readOnly: true },
      { host: "/x/$HOME/`id`;&|*(1)", container: "/y z" },
    ]);
    expect(m).toEqual([
      "type=bind,source=/home/a b/my jobs,target=/work",
      "type=bind,source=C:\\Users\\Some One\\a b,target=/in,readonly",
      "type=bind,source=/x/$HOME/`id`;&|*(1),target=/y z",
    ]);
  });

  test("a container path may contain a colon (the --mount form has no colon ambiguity)", () => {
    expect(mountsOf([{ host: "/a", container: "/w:x" }])).toEqual(["type=bind,source=/a,target=/w:x"]);
  });

  test("rejects a comma in either path: it would end the source/target field and let the rest add options", () => {
    expect(() => dockerArgs([], { ...base, mounts: [{ host: "/a,readonly=false", container: "/w" }] })).toThrow(/comma/);
    expect(() => dockerArgs([], { ...base, mounts: [{ host: "/a", container: "/w,source=/etc" }] })).toThrow(/comma/);
    expect(() => dockerArgs([], { ...base, mounts: [{ host: "C:\\a,b", container: "/w" }] })).toThrow(/comma/);
  });

  test("rejects a double quote in either path: CSV quoting would re-split the option", () => {
    expect(() => dockerArgs([], { ...base, mounts: [{ host: '/a"b', container: "/w" }] })).toThrow(/quote/);
    expect(() => dockerArgs([], { ...base, mounts: [{ host: "/a", container: '/w"x' }] })).toThrow(/quote/);
  });

  test("rejects a newline, carriage return or NUL in either path", () => {
    for (const bad of ["\n", "\r", "\0"]) {
      expect(() => dockerArgs([], { ...base, mounts: [{ host: `/a${bad}b`, container: "/w" }] })).toThrow(/control|newline|NUL/);
      expect(() => dockerArgs([], { ...base, mounts: [{ host: "/a", container: `/w${bad}b` }] })).toThrow(/control|newline|NUL/);
    }
  });

  test("rejects a relative container path: the container is always Linux, whatever the host is", () => {
    for (const c of ["work", "./work", "C:\\work", "C:/work", "\\\\server\\share", ""]) {
      expect(() => dockerArgs([], { ...base, mounts: [{ host: "/a", container: c }] })).toThrow(/container path must be absolute/);
    }
  });

  test("a bad mount fails before any docker argument list is returned, even when earlier mounts are fine", () => {
    expect(() => dockerArgs([], { ...base, mounts: [{ host: "/ok", container: "/ok" }, { host: "/a,b", container: "/w" }] })).toThrow(/comma/);
  });

  test("the argument list is a plain array of strings for spawn: no shell, so nothing is quoted or interpreted", () => {
    const args = dockerArgs(["verify", "$(touch pwned)", "a b"], { ...base, mounts: [{ host: "C:\\Users\\Some One\\w", container: "/work", readOnly: true }] });
    expect(Array.isArray(args)).toBe(true);
    expect(args.every((a) => typeof a === "string")).toBe(true);
    expect(args.slice(-3)).toEqual(["verify", "$(touch pwned)", "a b"]); // user args are separate elements, verbatim
    expect(args).toContain("type=bind,source=C:\\Users\\Some One\\w,target=/work,readonly");
  });
});

describe("isHostAbsolute (platform-independent)", () => {
  test("accepts POSIX absolute, Windows drive (either slash, either case) and UNC paths", () => {
    for (const p of ["/", "/a/b", "C:\\", "C:\\Users\\x", "C:/", "C:/Users/x", "z:\\a", "\\\\server\\share", "\\\\server\\share\\dir", "//server/share/dir"]) {
      expect(isHostAbsolute(p), p).toBe(true);
    }
  });

  test("rejects relative, drive-relative, bare-drive, empty, and device-namespace paths", () => {
    for (const p of ["", "a", "a/b", "./a", "../a", "C:", "C:a", "C:a\\b", "\\a", "\\\\server", "\\\\server\\", "\\\\?\\C:\\x", "\\\\.\\pipe\\x", "~/a", "file:///a"]) {
      expect(isHostAbsolute(p), p).toBe(false);
    }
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

  test("spawn gets the arguments as an array, so a Windows path with spaces and shell characters arrives as one verbatim argument", async () => {
    const host = "C:\\Users\\Some One\\a b;$(id)&x";
    const r = await runPipeline(["verify", "$(id)", "a b"], { ...base, mounts: [{ host, container: "/work", readOnly: true }], bin: fake });
    const argv = JSON.parse(Buffer.from(r.stdout).toString()) as string[];
    expect(argv[argv.indexOf("--mount") + 1]).toBe(`type=bind,source=${host},target=/work,readonly`);
    expect(argv.slice(-3)).toEqual(["verify", "$(id)", "a b"]);
  });

  test("a rejected mount rejects the promise and never starts docker", async () => {
    const log = join(mkdtempSync(join(tmpdir(), "fabswarm-")), "docker.log");
    await expect(runPipeline(["version"], { ...base, mounts: [{ host: "/a,b", container: "/w" }], bin: fake, env: { FAKE_LOG: log } })).rejects.toThrow(/comma/);
    expect(existsSync(log)).toBe(false);
  });

  test("on timeout it kills the container by name, not just the docker client, and reports timedOut", async () => {
    const log = join(mkdtempSync(join(tmpdir(), "fabswarm-")), "docker.log");
    const r = await runPipeline(["route"], { ...base, bin: fake, env: { FAKE_SLEEP_MS: "5000", FAKE_LOG: log }, timeoutMs: 200 });
    expect(r.timedOut).toBe(true);
    expect(r.code).not.toBe(0);
    const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
    expect(calls[0]![0]).toBe("run");
    expect(calls[1]).toEqual(["kill", "fabswarm-test"]);
  });

  test.skipIf(!process.env.PCBX_DOCKER)("the real image reports KiCad 10 (needs PCBX_DOCKER=1 and the H1 image)", async () => {
    const r = await runPipeline(["version"], { mounts: [] });
    expect(r.code).toBe(0);
    expect(JSON.parse(Buffer.from(r.stdout).toString()).kicad).toMatch(/^10\.0/);
  });
});
