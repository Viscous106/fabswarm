// Replay the client's SIGNED quote verdicts (QuoteLog events) from one copy of the market API into another.
//
// Why: the client agent logs each verdict to the API it is using. A job run against a laptop's API has its chain events on the
// hosted (box) API, which indexes the chain, but not its verdicts, so the hosted job page shows no Quote check (6 Dec: jobs 7, 9,
// 10, 11). Each entry carries the client's EIP-191 signature, and the target re-verifies it (POST /logs/quote: 401 on a changed
// entry, 409 DUPLICATE_LOG for one it already has), so a replay cannot forge or double a verdict.
//
//   node scripts/src/replay-quote-logs.ts --from-db data/<api>.sqlite --to https://<tunnel> --jobs 7,9,10,11            dry run
//   PCBX_API_TOKEN=... node scripts/src/replay-quote-logs.ts --from-db ... --to ... --jobs 7,9,10,11 --send             sends
//   --from-api <url> reads GET /events of another running API instead of a database file.
// The token (the box's PCBX_WRITE_TOKEN) is read from the environment only and never printed.
import { DatabaseSync } from "node:sqlite";
import { QuoteLogEntry } from "@fabswarm/core";

export interface SignedLog {
  entry: QuoteLogEntry;
  signature: string;
}

// QuoteLog event data is the entry plus its signature (services/api jobRoutes POST /logs/quote). Anything else is skipped.
export function signedLogsOf(events: readonly { type: string; jobId: number; data: Record<string, unknown> }[], jobs?: ReadonlySet<number>): SignedLog[] {
  const out: SignedLog[] = [];
  for (const e of events) {
    if (e.type !== "QuoteLog" || (jobs && !jobs.has(e.jobId))) continue;
    const { signature, ...rest } = e.data as { signature?: unknown } & Record<string, unknown>;
    const entry = QuoteLogEntry.safeParse(rest);
    if (!entry.success || typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) continue;
    out.push({ entry: entry.data, signature });
  }
  return out;
}

export function eventsFromDb(path: string): { type: string; jobId: number; data: Record<string, unknown> }[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare("SELECT type, job_id, data FROM events WHERE type = 'QuoteLog' ORDER BY seq").all() as { type: string; job_id: number; data: string }[];
    return rows.map((r) => ({ type: r.type, jobId: Number(r.job_id), data: JSON.parse(r.data) as Record<string, unknown> }));
  } finally {
    db.close();
  }
}

export async function eventsFromApi(url: string, f: typeof fetch = fetch): Promise<{ type: string; jobId: number; data: Record<string, unknown> }[]> {
  const res = await f(`${url.replace(/\/+$/, "")}/events?since=0&limit=5000`);
  if (!res.ok) throw new Error(`GET /events at the source answered ${res.status}`);
  return (await res.json()) as { type: string; jobId: number; data: Record<string, unknown> }[];
}

export type ReplayOutcome = { log: SignedLog; result: "sent" | "already-there" | "dry-run" | "refused"; detail?: string };

export async function replay(logs: readonly SignedLog[], o: { to: string; send: boolean; token?: string; fetch?: typeof fetch }): Promise<ReplayOutcome[]> {
  const f = o.fetch ?? fetch;
  const out: ReplayOutcome[] = [];
  for (const log of logs) {
    if (!o.send) {
      out.push({ log, result: "dry-run" });
      continue;
    }
    const res = await f(`${o.to.replace(/\/+$/, "")}/logs/quote`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) },
      body: JSON.stringify({ ...log.entry, signature: log.signature }),
    });
    const body = (await res.json().catch(() => ({}))) as { code?: string; txRef?: string };
    if (res.ok) out.push({ log, result: "sent", detail: body.txRef });
    else if (res.status === 409 && body.code === "DUPLICATE_LOG") out.push({ log, result: "already-there" });
    else out.push({ log, result: "refused", detail: `${res.status} ${body.code ?? ""}`.trim() });
  }
  return out;
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const fromDb = arg(argv, "--from-db");
  const fromApi = arg(argv, "--from-api");
  const to = arg(argv, "--to");
  const jobsArg = arg(argv, "--jobs");
  const send = argv.includes("--send");
  const fail = (m: string): never => {
    console.error(`replay-quote-logs: ${m}`);
    process.exit(1);
  };
  if (!to || (!fromDb && !fromApi) || (fromDb && fromApi)) fail("usage: --from-db <file> | --from-api <url>, --to <url>, [--jobs 7,9], [--send]");
  const jobs = jobsArg ? new Set(jobsArg.split(",").map((s) => Number(s.trim())).filter((n) => Number.isSafeInteger(n) && n > 0)) : undefined;
  const token = process.env.PCBX_API_TOKEN?.trim() || undefined;
  if (send && !token) fail("--send needs PCBX_API_TOKEN (the target's write token) in the environment");
  try {
    const events = fromDb ? eventsFromDb(fromDb) : await eventsFromApi(fromApi!);
    const logs = signedLogsOf(events, jobs);
    console.log(`${logs.length} signed quote log(s)${jobs ? ` for job(s) ${[...jobs].join(", ")}` : ""} from ${fromDb ?? fromApi}${send ? `, sending to ${to}` : " (dry run: add --send to post them)"}`);
    for (const r of await replay(logs, { to: to!, send, ...(token ? { token } : {}) })) {
      const e = r.log.entry;
      console.log(`  job ${e.jobId} ${e.manufacturer.padEnd(20)} ${e.ok ? "OK     " : "REFUSED"} ${e.amount.padStart(10)} (${e.reasons.join(",") || "-"})  ${r.result}${r.detail ? ` ${r.detail}` : ""}`);
    }
  } catch (e) {
    fail((e as Error).message);
  }
}
