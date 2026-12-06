// Replay the files of jobs (the draft, the rules, every revealed layout, every verifier report, the print record, and the fab
// files a print manifest lists) from one copy of the market API into another.
//
// Why: a job run against a laptop's API has its chain events on the hosted (box) API, which indexes the chain, but not its files,
// so the hosted job page says "This API does not store the layout file" (6 Dec: jobs 12-20). Files are content-addressed: the
// target stores bytes under their own keccak hash and this script checks the hash it answers, so a replay can only add the exact
// file a job page asks for, never change one.
//
//   node scripts/src/replay-files.ts --from http://localhost:8790 --to https://<tunnel>                       dry run, every job
//   node scripts/src/replay-files.ts --from http://localhost:8790 --to https://<tunnel> --jobs 12,13           dry run, two jobs
//   PCBX_API_TOKEN=... node scripts/src/replay-files.ts --from ... --to ... [--from-db data/<api>.sqlite] --send
// --from-db also finds the fab files a print manifest lists (by sha256) in that database. The token (the box's PCBX_WRITE_TOKEN)
// is read from the environment only and never printed.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { hashBytes } from "@fabswarm/core";

export interface JobFiles {
  jobId: number;
  draftHash?: string;
  rulesHash?: string;
  reveals?: { layoutHash: string }[];
  scores?: { reportHash: string }[];
  prints?: { type: string; ref: string }[];
}

export interface FileRef {
  hash: string;
  what: string; // for the report: "job 12 layout 2", ...
}

const HASH = /^0x[0-9a-f]{64}$/;

// Every file a job page can open, in page order, each hash once.
export function filesOfJob(job: JobFiles): FileRef[] {
  const out: FileRef[] = [];
  const add = (hash: string | undefined, what: string) => {
    const h = hash?.toLowerCase();
    if (h && HASH.test(h) && !out.some((f) => f.hash === h)) out.push({ hash: h, what: `job ${job.jobId} ${what}` });
  };
  add(job.draftHash, "draft");
  add(job.rulesHash, "rules");
  (job.reveals ?? []).forEach((r, i) => add(r.layoutHash, `layout ${i + 1}`));
  (job.scores ?? []).forEach((s, i) => add(s.reportHash, `report ${i + 1}`));
  // PrintDone's ref is a file (the fab manifest, or a real machine's photo). PrintStarted's ref is the PAYMENT (an escrow lock
  // tx hash or an x402 settlement id), not a file, so it is never listed.
  for (const p of job.prints ?? []) if (p.type === "PrintDone") add(p.ref, "print record");
  return out;
}

// The fab files a print manifest ({ files: [{ name, sha256 }] }) lists, found by sha256 in a database's files table.
export function fabFilesOfManifest(manifest: Uint8Array, dbPath: string, jobId: number): FileRef[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(manifest));
  } catch {
    return []; // a photo (a real machine's PrintDone), not a manifest
  }
  const files = (parsed as { files?: { name?: unknown; sha256?: unknown }[] } | null)?.files;
  if (!Array.isArray(files)) return [];
  const want = new Map(files.filter((f) => typeof f.sha256 === "string" && typeof f.name === "string").map((f) => [String(f.sha256).toLowerCase(), String(f.name)]));
  if (want.size === 0) return [];
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const out: FileRef[] = [];
  try {
    for (const row of db.prepare("SELECT hash, bytes FROM files").iterate() as Iterable<{ hash: string; bytes: Uint8Array }>) {
      const name = want.get(createHash("sha256").update(row.bytes).digest("hex"));
      if (name) out.push({ hash: row.hash.toLowerCase(), what: `job ${jobId} fab file ${name}` });
    }
  } finally {
    db.close();
  }
  return out;
}

export type FileOutcome = { file: FileRef; result: "already-there" | "missing-at-source" | "dry-run" | "sent" | "refused"; detail?: string };

export async function replayFiles(files: readonly FileRef[], o: { from: string; to: string; send: boolean; token?: string; fetch?: typeof fetch }): Promise<FileOutcome[]> {
  const f = o.fetch ?? fetch;
  const from = o.from.replace(/\/+$/, ""), to = o.to.replace(/\/+$/, "");
  const out: FileOutcome[] = [];
  for (const file of files) {
    const there = await f(`${to}/files/${file.hash}`);
    if (there.ok) {
      out.push({ file, result: "already-there" });
      continue;
    }
    const src = await f(`${from}/files/${file.hash}`);
    if (!src.ok) {
      out.push({ file, result: "missing-at-source", detail: String(src.status) });
      continue;
    }
    const bytes = new Uint8Array(await src.arrayBuffer());
    if (hashBytes(bytes) !== file.hash) {
      out.push({ file, result: "refused", detail: "the source returned bytes with another hash" });
      continue;
    }
    if (!o.send) {
      out.push({ file, result: "dry-run", detail: `${bytes.length} bytes` });
      continue;
    }
    const res = await f(`${to}/files`, {
      method: "POST",
      headers: { "content-type": src.headers.get("content-type") ?? "application/octet-stream", ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) },
      body: bytes,
    });
    const body = (await res.json().catch(() => ({}))) as { hash?: string; code?: string };
    if (res.ok && body.hash === file.hash) out.push({ file, result: "sent", detail: `${bytes.length} bytes` });
    else out.push({ file, result: "refused", detail: res.ok ? `the target stored it as ${body.hash}` : `${res.status} ${body.code ?? ""}`.trim() });
  }
  return out;
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const from = arg(argv, "--from");
  const to = arg(argv, "--to");
  const fromDb = arg(argv, "--from-db");
  const jobsArg = arg(argv, "--jobs");
  const send = argv.includes("--send");
  const fail = (m: string): never => {
    console.error(`replay-files: ${m}`);
    process.exit(1);
  };
  if (!from || !to) fail("usage: --from <source api url> --to <target api url> [--jobs 12,13] [--from-db <source .sqlite>] [--send]");
  const token = process.env.PCBX_API_TOKEN?.trim() || undefined;
  if (send && !token) fail("--send needs PCBX_API_TOKEN (the target's write token) in the environment");
  try {
    const listed = jobsArg
      ? jobsArg.split(",").map((s) => Number(s.trim())).filter((n) => Number.isSafeInteger(n) && n > 0)
      : ((await (await fetch(`${to!.replace(/\/+$/, "")}/jobs`)).json()) as { jobId: number }[]).map((j) => j.jobId);
    const files: FileRef[] = [];
    for (const id of listed) {
      const res = await fetch(`${from!.replace(/\/+$/, "")}/jobs/${id}`);
      if (!res.ok) {
        console.log(`  job ${id}: not on the source (${res.status}), skipped`);
        continue;
      }
      const job = (await res.json()) as JobFiles;
      const refs = filesOfJob(job);
      if (fromDb) {
        for (const p of job.prints ?? []) {
          if (p.type !== "PrintDone") continue;
          const m = await fetch(`${from!.replace(/\/+$/, "")}/files/${p.ref.toLowerCase()}`);
          if (m.ok) for (const r of fabFilesOfManifest(new Uint8Array(await m.arrayBuffer()), fromDb, id)) if (!refs.some((x) => x.hash === r.hash)) refs.push(r);
        }
      }
      files.push(...refs.filter((r) => !files.some((x) => x.hash === r.hash)));
    }
    console.log(`${files.length} file(s) for ${listed.length} job(s) from ${from}${send ? `, sending to ${to}` : ` (dry run: add --send to post them to ${to})`}`);
    const results = await replayFiles(files, { from: from!, to: to!, send, ...(token ? { token } : {}) });
    for (const r of results) console.log(`  ${r.file.what.padEnd(34)} ${r.file.hash.slice(0, 12)}…  ${r.result}${r.detail ? ` (${r.detail})` : ""}`);
    const count = (k: FileOutcome["result"]) => results.filter((r) => r.result === k).length;
    console.log(`sent ${count("sent")}, already there ${count("already-there")}, would send ${count("dry-run")}, missing at the source ${count("missing-at-source")}, refused ${count("refused")}`);
    if (count("refused") > 0) process.exitCode = 1;
  } catch (e) {
    fail((e as Error).message);
  }
}
