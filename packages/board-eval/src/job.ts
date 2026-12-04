// Evaluate every layout revealed on one job: fetch each from the market API by its hash, re-hash the bytes (the API is
// never trusted), read the board and rank the designers. Names come from the registry's designer list when it has one.
import { hashBytes } from "@fabswarm/core";
import { evaluateFile, rank, type Entry } from "./evaluate.ts";

type Fetch = (url: string) => Promise<Response>;

interface JobJson {
  jobId: number;
  reveals: { designer: string; layoutHash: string; order: number }[];
  scores: { designer: string; pass: boolean; areaMm2: number; reportHash: string }[];
  winner: string | null;
}

export interface JobEvaluation {
  jobId: number;
  winner: string | null; // as the job board recorded it
  ranked: (Entry & { address: string; layoutHash: string; boardArea: number | null })[];
}

async function getJson<T>(f: Fetch, url: string): Promise<T | null> {
  const r = await f(url);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return (await r.json()) as T;
}

async function designerNames(f: Fetch, api: string, root: string): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    const list = await getJson<{ value: string }>(f, `${api}/registry/${encodeURIComponent(root)}/text/${encodeURIComponent(`eth.${root.replace(/\.eth$/, "")}.designers`)}`);
    for (const name of list ? (JSON.parse(list.value) as string[]) : []) {
      const a = await getJson<{ address: string }>(f, `${api}/registry/${encodeURIComponent(name)}/address`);
      if (a) names.set(a.address.toLowerCase(), name);
    }
  } catch {
    // names are a convenience: without them the table shows addresses
  }
  return names;
}

export async function evaluateJob(api: string, jobId: number, opts: { fetch?: Fetch; root?: string } = {}): Promise<JobEvaluation> {
  const f: Fetch = opts.fetch ?? ((u) => fetch(u));
  const base = api.replace(/\/+$/, "");
  const job = await getJson<JobJson>(f, `${base}/jobs/${jobId}`);
  if (!job) throw new Error(`there is no job ${jobId} at ${base}`);
  const names = await designerNames(f, base, opts.root ?? "fabswarm.eth");

  const entries = await Promise.all(
    job.reveals.map(async (r) => {
      const address = r.designer.toLowerCase();
      const score = job.scores.find((s) => s.designer.toLowerCase() === address);
      const entry = { id: names.get(address) ?? address, address, layoutHash: r.layoutHash, order: r.order, pass: score ? score.pass : null, boardArea: score?.areaMm2 ?? null };
      const res = await f(`${base}/files/${r.layoutHash}`);
      if (!res.ok) return { ...entry, evaluation: null, error: `layout not available (HTTP ${res.status})` };
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (hashBytes(bytes).toLowerCase() !== r.layoutHash.toLowerCase()) return { ...entry, evaluation: null, error: "the file does not hash to the revealed layout hash" };
      try {
        return { ...entry, evaluation: evaluateFile(new TextDecoder().decode(bytes)) };
      } catch (e) {
        return { ...entry, evaluation: null, error: (e as Error).message };
      }
    }),
  );
  return { jobId: job.jobId, winner: job.winner?.toLowerCase() ?? null, ranked: rank(entries) as JobEvaluation["ranked"] };
}
