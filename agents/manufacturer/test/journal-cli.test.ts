import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { PrintJournal } from "../src/journal.ts";
import { runJournalCli } from "../src/journal-cli.ts";

const cli = fileURLToPath(new URL("../src/journal-cli.ts", import.meta.url));
const file = () => join(mkdtempSync(join(tmpdir(), "fabswarm-jcli-")), "mill.journal.json");
// Runs the command in its own process, as an operator would: the journal lock is per process.
const run = (args: string[], path: string) =>
  spawnSync(process.execPath, [cli, ...args], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PCBX_JOURNAL_FILE: path }, encoding: "utf8", timeout: 20_000 });
// Writes a journal in its own process (and exits, releasing the lock), as the agent would have left it. `steps` is code run
// against the journal `j`.
const seed = (path: string, steps: string) => {
  const mod = JSON.stringify(new URL("../src/journal.ts", import.meta.url).href);
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `const { PrintJournal } = await import(${mod}); const j = PrintJournal.open(${JSON.stringify(path)}); ${steps}`], { encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
};

describe("journal show / release (operator only)", () => {
  test("show lists every job and its state", () => {
    const path = file();
    seed(path, `j.started(3); j.failedBeforeMotion(3, "UNSAFE_TOOLPATH"); j.started(5);`);
    const r = run(["show"], path);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/2 job\(s\)/);
    expect(r.stdout).toMatch(/job 3: failed-before-motion \(UNSAFE_TOOLPATH\)/);
    expect(r.stdout).toMatch(/job 5: started/);
  });

  test("release needs --bed-checked, then forgets the job; a cut board is never released", () => {
    const path = file();
    seed(path, `j.started(3); j.failedBeforeMotion(3, "NOT_READY"); j.started(4); j.milled(4);`);
    const no = run(["release", "3"], path);
    expect(no.status).toBe(2);
    expect(no.stderr).toMatch(/look at the machine bed first.*--bed-checked/);
    const yes = run(["release", "3", "--bed-checked"], path);
    expect(yes.status).toBe(0);
    expect(yes.stdout).toMatch(/job 3 released \(it was failed-before-motion, NOT_READY\)/);
    expect(run(["show"], path).stdout).not.toMatch(/job 3/);
    const cut = run(["release", "4", "--bed-checked"], path);
    expect(cut.status).toBe(1);
    expect(cut.stderr).toMatch(/never released/);
  });

  test("refuses while the agent holds the journal (stop the agent first)", () => {
    const path = file();
    PrintJournal.open(path).started(1); // this test process now holds the lock, like a running agent
    const r = run(["release", "1", "--bed-checked"], path);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/in use by another running process[\s\S]*Stop the manufacturer agent first/);
  });

  test("usage errors", () => {
    const errs: string[] = [];
    const e = (l: string) => errs.push(l);
    expect(runJournalCli([], {}, () => {}, e)).toBe(2);
    expect(runJournalCli(["release", "x", "--bed-checked"], { PCBX_JOURNAL_FILE: file() }, () => {}, e)).toBe(2);
    expect(runJournalCli(["show", "--name", "Bad Name"], {}, () => {}, e)).toBe(2);
    expect(runJournalCli(["show", "--bogus"], {}, () => {}, e)).toBe(2);
  });
});
