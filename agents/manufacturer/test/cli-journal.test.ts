import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parseCli } from "../src/cli.ts";

const KEY = `0x${"ab".repeat(32)}`;
const base = { PCBX_AGENT_KEY: KEY, PCBX_MACHINE_CONFIG: "/etc/pcbx/machine.json" };
const real = (env: Record<string, string | undefined> = {}) => parseCli(["--name", "mill.pcbx.eth", "--machine", "grbl"], { ...base, ...env });

describe("the print journal path", () => {
  test("a real machine always has a journal file: PCBX_JOURNAL_FILE, else <data dir>/<name>.journal.json", () => {
    expect(real({ PCBX_JOURNAL_FILE: join("/var", "pcbx", "j.json") }).journalFile).toBe(join("/var", "pcbx", "j.json"));
    expect(real({ PCBX_DATA_DIR: join("/srv", "pcbx") }).journalFile).toBe(join("/srv", "pcbx", "mill.pcbx.eth.journal.json"));
  });

  test("without any setting the file lives in the user's state directory, not in the working directory", () => {
    const f = real({ XDG_STATE_HOME: undefined, LOCALAPPDATA: undefined }).journalFile!;
    expect(f.startsWith(homedir())).toBe(true);
    expect(f.endsWith("mill.pcbx.eth.journal.json")).toBe(true);
  });

  test("the simulated manufacturer keeps no file unless asked (nothing to protect, and the demo leaves no files behind)", () => {
    const sim = (env: Record<string, string | undefined> = {}) => parseCli(["--name", "mill.pcbx.eth", "--simulate"], { PCBX_AGENT_KEY: KEY, ...env });
    expect("journalFile" in sim()).toBe(false);
    expect(sim({ PCBX_JOURNAL_FILE: join("/x", "j.json") }).journalFile).toBe(join("/x", "j.json"));
  });
});
