import { describe, expect, test } from "vitest";
import { CliError, parseCli } from "../src/cli.ts";

const KEY = `0x${"ab".repeat(32)}`;
const env = { PCBX_AGENT_KEY: KEY, PCBX_MACHINE_CONFIG: "/etc/fabswarm/machine.json" };
const ok = (args: string[], e: Record<string, string | undefined> = env) => parseCli(args, e);
const refuses = (args: string[], e: Record<string, string | undefined>, message: RegExp) => {
  expect(() => parseCli(args, e)).toThrow(CliError);
  expect(() => parseCli(args, e)).toThrow(message);
};

describe("parseCli: --machine marlin (the Ender 3)", () => {
  test("is accepted like grbl, with the same config and arm file", () => {
    expect(ok(["--name", "mill.fabswarm.eth", "--machine", "marlin"]).machine).toEqual({ kind: "marlin", configPath: "/etc/fabswarm/machine.json" });
    expect(() => parseCli(["--name", "a.b", "--machine", "marlin", "--cheat"], env)).toThrow(/--cheat/);
  });
});

describe("parseCli: --machine grbl", () => {
  test("the real mill: name, --machine grbl and the config path from the environment", () => {
    const c = ok(["--name", "mill.fabswarm.eth", "--machine", "grbl"]);
    expect(c.simulate).toBe(false);
    expect(c.machine).toEqual({ kind: "grbl", configPath: "/etc/fabswarm/machine.json" });
    expect(c.cheat).toBe(1);
    expect(c.name).toBe("mill.fabswarm.eth");
  });
  test("PCBX_ARMED_FILE is carried through; empty means unset", () => {
    expect(ok(["--name", "a.b", "--machine", "grbl"], { ...env, PCBX_ARMED_FILE: "/run/ARMED" }).machine).toEqual({ kind: "grbl", configPath: "/etc/fabswarm/machine.json", armedFile: "/run/ARMED" });
    expect(ok(["--name", "a.b", "--machine", "grbl"], { ...env, PCBX_ARMED_FILE: "" }).machine).toEqual({ kind: "grbl", configPath: "/etc/fabswarm/machine.json" });
  });
  test("--simulate is unchanged: no machine, simulate true, the machine variables are ignored", () => {
    const c = ok(["--name", "mill.fabswarm.eth", "--simulate"], { PCBX_AGENT_KEY: KEY });
    expect(c.simulate).toBe(true);
    expect("machine" in c).toBe(false);
    expect(ok(["--name", "mill.fabswarm.eth", "--simulate"]).machine).toBeUndefined();
  });
  test("the simulated cheat still works with --simulate", () => {
    expect(ok(["--name", "sim.fabswarm.eth", "--simulate", "--cheat"], { PCBX_AGENT_KEY: KEY }).cheat).toBe(1.4);
  });

  test.each([
    ["no config path in the environment", ["--name", "a.b", "--machine", "grbl"], { PCBX_AGENT_KEY: KEY }, /PCBX_MACHINE_CONFIG/],
    ["an empty config path", ["--name", "a.b", "--machine", "grbl"], { PCBX_AGENT_KEY: KEY, PCBX_MACHINE_CONFIG: "" }, /PCBX_MACHINE_CONFIG/],
    ["both --simulate and --machine", ["--name", "a.b", "--simulate", "--machine", "grbl"], env, /not both/],
    ["neither --simulate nor --machine", ["--name", "a.b"], env, /--simulate.*--machine grbl\|marlin/],
    ["an unknown machine type", ["--name", "a.b", "--machine", "prusa"], env, /--machine must be "grbl".*or "marlin"/],
    ["--machine with no value", ["--name", "a.b", "--machine"], env, /machine/],
    ["--cheat on a real machine", ["--name", "a.b", "--machine", "grbl", "--cheat"], env, /--cheat.*simulated/],
    ["--cheat with a value on a real machine", ["--name", "a.b", "--machine", "grbl", "--cheat", "1.5"], env, /--cheat/],
    ["no agent key", ["--name", "a.b", "--machine", "grbl"], { PCBX_MACHINE_CONFIG: "/x" }, /PCBX_AGENT_KEY/],
    ["no name", ["--machine", "grbl"], env, /--name/],
  ])("refuses %s", (_n, args, e, message) => refuses(args, e, message));
});
