// demo.sh's wait for the API's /health in chain mode: `node scripts/src/wait-health.ts <url> [--stall-seconds N] [--pid P]`.
// Exit 0 at the first HTTP 200. While /health says 503 the wait goes on as long as the indexer makes PROGRESS (its indexedBlock
// grows), printing `indexing: <indexed>/<head> (<n> blocks behind)` every few seconds: a first catch-up on a live chain can take
// many minutes and must not be cut off at a fixed time. It gives up (exit 1) only after a long stretch with no progress
// (default 300 s, PCBX_WAIT_STALL_SECONDS or --stall-seconds), or at once when --pid names a process that has died.
// It never prints the URL (the API's own port only, but the habit matters) and the API never serves an RPC URL on /health.

export interface HealthSample {
  status: number;
  indexedBlock?: number;
  head?: number | null;
  lagging?: string | null;
}

export function parseHealth(status: number, body: string): HealthSample {
  const sample: HealthSample = { status };
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return sample;
  }
  if (!v || typeof v !== "object") return sample;
  const o = v as Record<string, unknown>;
  if (typeof o.indexedBlock === "number" && Number.isFinite(o.indexedBlock)) sample.indexedBlock = o.indexedBlock;
  if (o.head === null || (typeof o.head === "number" && Number.isFinite(o.head))) sample.head = o.head as number | null;
  if (o.lagging === null || typeof o.lagging === "string") sample.lagging = o.lagging;
  return sample;
}

export function stallSeconds(env: Record<string, string | undefined>, fallback: number): number {
  const v = env.PCBX_WAIT_STALL_SECONDS?.trim();
  return v && /^\d+$/.test(v) && Number(v) > 0 ? Number(v) : fallback;
}

export interface WaitOptions {
  url: string;
  stallMs: number; // give up after this long with no progress
  pollMs?: number; // between samples (default 2000)
  reportMs?: number; // between progress lines (default 10000)
  fetch?: (url: string) => Promise<Response>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  alive?: () => boolean; // false: the API process is gone, stop at once
}

export async function waitForIndexer(o: WaitOptions): Promise<{ ok: boolean; reason?: string }> {
  const fetchFn = o.fetch ?? ((u: string) => fetch(u, { signal: AbortSignal.timeout(5000) }));
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = o.log ?? console.log;
  const pollMs = o.pollMs ?? 2000;
  const reportMs = o.reportMs ?? 10_000;
  const started = now();
  let lastProgress = started;
  let lastReport = -Infinity;
  let best = -1;
  let last: HealthSample | null = null;
  for (;;) {
    if (o.alive && !o.alive()) return { ok: false, reason: "the API process is gone (see its log)" };
    let sample: HealthSample | null = null;
    try {
      const res = await fetchFn(o.url);
      sample = parseHealth(res.status, await res.text());
    } catch {
      sample = null; // not answering: no progress
    }
    if (sample?.status === 200) return { ok: true };
    last = sample;
    const t = now();
    if (sample?.indexedBlock !== undefined && sample.indexedBlock > best) {
      best = sample.indexedBlock;
      lastProgress = t;
    }
    if (t - lastProgress >= o.stallMs) {
      const where = last?.indexedBlock !== undefined ? `indexed ${last.indexedBlock}/${last.head ?? "?"}` : last ? `HTTP ${last.status}` : "no answer";
      const why = last?.lagging ? `; ${last.lagging}` : "";
      return { ok: false, reason: `no progress for ${Math.round(o.stallMs / 1000)} s (${where}${why})` };
    }
    if (t - lastReport >= reportMs) {
      lastReport = t;
      if (sample?.indexedBlock !== undefined && typeof sample.head === "number") log(`indexing: ${sample.indexedBlock}/${sample.head} (${Math.max(0, sample.head - sample.indexedBlock)} blocks behind)`);
      else if (sample?.indexedBlock !== undefined) log(`indexing: at block ${sample.indexedBlock}, head unknown${sample.lagging ? ` (${sample.lagging})` : ""}`);
      else log(sample ? `waiting: the API answered HTTP ${sample.status}` : "waiting: the API does not answer yet");
    }
    await sleep(pollMs);
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const arg = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const url = args.find((a) => /^https?:\/\//.test(a));
  if (!url) {
    console.error("usage: node scripts/src/wait-health.ts <health-url> [--stall-seconds N] [--pid P]");
    process.exit(2);
  }
  const stall = arg("--stall-seconds") ? stallSeconds({ PCBX_WAIT_STALL_SECONDS: arg("--stall-seconds") }, 300) : stallSeconds(process.env, 300);
  const pid = Number(arg("--pid") ?? 0);
  const alive = pid > 0 ? () => { try { process.kill(pid, 0); return true; } catch { return false; } } : undefined;
  const r = await waitForIndexer({ url, stallMs: stall * 1000, ...(alive ? { alive } : {}) });
  if (!r.ok) {
    console.error(`gave up waiting for the API's /health: ${r.reason}. Raise PCBX_WAIT_STALL_SECONDS if the node is only slow.`);
    process.exit(1);
  }
  process.exit(0);
}
