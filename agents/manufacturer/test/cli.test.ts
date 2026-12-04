import { describe, expect, test } from "vitest";
import { CliError, DEFAULT_CHEAT, parseCli } from "../src/cli.ts";

const KEY = `0x${"ab".repeat(32)}`;
const env = { PCBX_AGENT_KEY: KEY };
const ok = (args: string[], e: Record<string, string | undefined> = env) => parseCli(args, e);

describe("parseCli", () => {
  test("the honest mill: name and --simulate, defaults for the rest", () => {
    expect(ok(["--name", "mill.fabswarm.eth", "--simulate"])).toEqual({
      name: "mill.fabswarm.eth", cheat: 1, simulate: true, port: 8791, apiUrl: "http://localhost:8787", image: "fabswarm-pipeline:dev", printSeconds: 8, key: KEY,
    });
  });

  test("--cheat alone means the demo factor; --cheat <n> sets it", () => {
    expect(ok(["--name", "sim.fabswarm.eth", "--simulate", "--cheat"]).cheat).toBe(DEFAULT_CHEAT);
    expect(ok(["--name", "sim.fabswarm.eth", "--cheat", "--simulate"]).cheat).toBe(DEFAULT_CHEAT); // followed by another flag
    expect(ok(["--name", "sim.fabswarm.eth", "--simulate", "--cheat", "1.25"]).cheat).toBe(1.25);
  });

  test("env overrides", () => {
    const c = ok(["--name", "mill.fabswarm.eth", "--simulate"], { ...env, PORT: "9000", PCBX_API_URL: "http://api:1", PCBX_PIPELINE_IMAGE: "img:1", PCBX_PRINT_SECONDS: "0" });
    expect([c.port, c.apiUrl, c.image, c.printSeconds]).toEqual([9000, "http://api:1", "img:1", 0]);
  });

  test.each([
    ["no name", ["--simulate"], env, /--name/],
    ["a name that is not a registry name", ["--name", "Mill!", "--simulate"], env, /--name/],
    ["no --simulate (there is no machine yet)", ["--name", "mill.fabswarm.eth"], env, /--simulate/],
    ["no key", ["--name", "mill.fabswarm.eth", "--simulate"], {}, /PCBX_AGENT_KEY/],
    ["a short key", ["--name", "mill.fabswarm.eth", "--simulate"], { PCBX_AGENT_KEY: "0x12" }, /PCBX_AGENT_KEY/],
    ["a cheat factor of 1 or less", ["--name", "a.b", "--simulate", "--cheat", "1"], env, /--cheat/],
    ["a cheat factor that is not a number", ["--name", "a.b", "--simulate", "--cheat", "lots"], env, /--cheat/],
    ["an unknown flag", ["--name", "a.b", "--simulate", "--bogus"], env, /bogus/],
    ["a port out of range", ["--name", "a.b", "--simulate", "--port", "70000"], env, /port/],
    ["negative print time", ["--name", "a.b", "--simulate"], { ...env, PCBX_PRINT_SECONDS: "-1" }, /PCBX_PRINT_SECONDS/],
  ])("refuses %s", (_label, args, e, message) => {
    expect(() => parseCli(args, e)).toThrow(CliError);
    expect(() => parseCli(args, e)).toThrow(message);
  });
});
