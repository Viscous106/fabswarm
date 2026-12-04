// The operator's view of a real machine's print journal (journal.ts). Run it with the manufacturer agent STOPPED: the journal is
// locked by the running agent, so this refuses while it runs (two writers would overwrite each other).
//
//   pnpm -F @fabswarm/manufacturer journal show --name mill.fabswarm.eth
//   pnpm -F @fabswarm/manufacturer journal release <jobId> --bed-checked --name mill.fabswarm.eth
//
// `release` forgets a job that is `started` (the agent stopped mid-print) or `failed-before-motion` (the driver proved nothing
// moved), so the paid job can print again on the next start. It is the operator's statement that they looked at the bed and it
// is clear: a half-cut board must be removed first. A milled or done job is never released. This is deliberately not an HTTP
// route and not something an agent can do.
// The journal file: PCBX_JOURNAL_FILE, else <PCBX_DATA_DIR or the user's state dir>/<name>.journal.json, as for the agent.
import { parseArgs } from "node:util";
import { journalPath } from "./cli.ts";
import { JournalError, PrintJournal } from "./journal.ts";

export function runJournalCli(argv: string[], env: Record<string, string | undefined>, out: (l: string) => void, err: (l: string) => void, open = (p: string) => PrintJournal.open(p)): number {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { name: { type: "string" }, "bed-checked": { type: "boolean" } }, allowPositionals: true, strict: true });
  } catch (e) {
    err((e as Error).message);
    return 2;
  }
  const { values, positionals } = parsed;
  const [cmd, id] = positionals;
  const name = values.name ?? "mill.fabswarm.eth";
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) {
    err("--name must be the manufacturer's registry name, e.g. mill.fabswarm.eth");
    return 2;
  }
  if (cmd !== "show" && cmd !== "release") {
    err("usage: journal show [--name mill.fabswarm.eth] | journal release <jobId> --bed-checked [--name mill.fabswarm.eth]");
    return 2;
  }
  const path = journalPath(name, env);
  let journal: PrintJournal;
  try {
    journal = open(path);
  } catch (e) {
    err(e instanceof JournalError && e.code === "LOCKED" ? `${e.message}\nStop the manufacturer agent first.` : (e as Error).message);
    return 1;
  }
  if (cmd === "show") {
    const rows = journal.entries();
    out(`${path}: ${rows.length} job(s)`);
    for (const [jobId, e] of rows.sort((a, b) => a[0] - b[0])) out(`  job ${jobId}: ${e.state}${e.error ? ` (${e.error})` : ""}${e.photoHash ? ` photo ${e.photoHash}` : ""}`);
    return 0;
  }
  if (!id || !/^[1-9]\d{0,15}$/.test(id)) {
    err("release needs a job id: journal release <jobId> --bed-checked");
    return 2;
  }
  if (!values["bed-checked"]) {
    err(`look at the machine bed first (remove any half-cut board), then run: journal release ${id} --bed-checked`);
    return 2;
  }
  try {
    const was = journal.release(Number(id), { bedChecked: true });
    out(`job ${id} released (it was ${was.state}${was.error ? `, ${was.error}` : ""}). Start the agent again: its resume prints the paid job from the start.`);
    return 0;
  } catch (e) {
    err((e as Error).message);
    return 1;
  }
}

if (import.meta.main) process.exitCode = runJournalCli(process.argv.slice(2), process.env, (l) => console.log(l), (l) => console.error(l));
