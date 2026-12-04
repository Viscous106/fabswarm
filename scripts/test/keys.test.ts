import { mkdtempSync, rmSync, statSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { ACTORS, generateEnv, parseActors, parseEnv, writeEnvFile } from "../src/keys.ts";

const made: string[] = [];
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "fabswarm-keys-"));
  made.push(d);
  return d;
};
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

describe("generateEnv", () => {
  test("gives every actor its own fresh 32-byte key, plus an operator token", () => {
    const env = parseEnv(generateEnv());
    const keys = ACTORS.map((a) => env[`PCBX_KEY_${a.toUpperCase()}`]!);
    for (const k of keys) expect(k).toMatch(/^0x[0-9a-f]{64}$/);
    expect(new Set(keys).size).toBe(ACTORS.length);
    expect(env.PCBX_OPERATOR_TOKEN).toMatch(/^[0-9a-f]{48}$/);
  });

  test("two runs never give the same keys", () => {
    expect(generateEnv()).not.toBe(generateEnv());
  });

  test("the actors are the client, three designers, the verifier and both manufacturers", () => {
    expect([...ACTORS]).toEqual(["client", "d1", "d2", "d3", "verifier", "mill", "sim"]);
  });
});

describe("parseActors", () => {
  test("derives each actor's lowercase address from its key, and the registry name where it has one", () => {
    const env = parseEnv(generateEnv());
    const actors = parseActors(env, "fabswarm.eth");
    expect(actors.map((a) => a.id)).toEqual([...ACTORS]);
    for (const a of actors) expect(a.address).toMatch(/^0x[0-9a-f]{40}$/);
    expect(actors.find((a) => a.id === "mill")).toMatchObject({ name: "mill.fabswarm.eth", key: env.PCBX_KEY_MILL });
    expect(actors.find((a) => a.id === "verifier")?.name).toBe("verifier.fabswarm.eth");
    expect(actors.find((a) => a.id === "client")?.name).toBeUndefined(); // the client agent has no registry name in phase 1
  });

  test("the same key always gives the same address", () => {
    const env = parseEnv(generateEnv());
    expect(parseActors(env, "fabswarm.eth")).toEqual(parseActors(env, "fabswarm.eth"));
  });

  test.each([
    ["a missing key", (e: Record<string, string>) => delete e.PCBX_KEY_MILL, /PCBX_KEY_MILL/],
    ["a short key", (e: Record<string, string>) => (e.PCBX_KEY_D2 = "0x12"), /PCBX_KEY_D2/],
    ["a key that is not hex", (e: Record<string, string>) => (e.PCBX_KEY_SIM = `0x${"zz".repeat(32)}`), /PCBX_KEY_SIM/],
  ])("refuses %s, naming the variable", (_l, break_, message) => {
    const env = parseEnv(generateEnv());
    break_(env);
    expect(() => parseActors(env, "fabswarm.eth")).toThrow(message);
  });
});

describe("writeEnvFile", () => {
  test("writes a private file (0600) that parses back", () => {
    const f = join(dir(), "fabswarm.env");
    writeEnvFile(f);
    // POSIX permission bits do not exist on Windows (chmod only toggles read-only).
    if (process.platform !== "win32") expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(Object.keys(parseEnv(readFileSync(f, "utf8")))).toContain("PCBX_KEY_CLIENT");
  });

  test("never overwrites an existing file unless forced: it may hold keys somebody still uses", () => {
    const f = join(dir(), "fabswarm.env");
    writeFileSync(f, "PCBX_KEY_CLIENT=0x01\n");
    expect(() => writeEnvFile(f)).toThrow(/exists/);
    expect(readFileSync(f, "utf8")).toBe("PCBX_KEY_CLIENT=0x01\n");
    writeEnvFile(f, { force: true });
    expect(readFileSync(f, "utf8")).not.toBe("PCBX_KEY_CLIENT=0x01\n");
  });
});

describe("parseEnv", () => {
  test("reads KEY=value lines, ignoring blanks and comments", () => {
    expect(parseEnv("# c\n\nA=1\nB = two \nC=a=b\n")).toEqual({ A: "1", B: "two", C: "a=b" });
  });
});
