// The unlock form's logic: compare the access code, rate limit the failures, and hand back what the cookie holds. Pure (the caller passes the time and
// the client, and sets the cookie), so the limit is testable. One instance per server process (runtime.ts); a restart forgets the failures.
// Failures are counted per client address (so one stranger's guesses cannot lock every judge out) under a much higher site-wide ceiling (so a flood from
// many addresses still stops), and the table of addresses is bounded.
import { codeMatches, makeSession, SESSION_SECONDS } from "./guard.ts";

export const WINDOW_MS = 10 * 60_000;
export const MAX_PER_CLIENT = 8;

export type UnlockResult = { ok: true; token: string; maxAgeSec: number } | { ok: false; message: string };
export interface Unlock {
  attempt(given: unknown, code: string, secret: string, nowMs: number, client: string): UnlockResult;
}

// The address the proxy saw: the LAST x-forwarded-for entry (a client can write the earlier ones), else x-real-ip, else one shared bucket.
export function clientKey(headers: { get(name: string): string | null }): string {
  const last = headers.get("x-forwarded-for")?.split(",").map((x) => x.trim()).filter(Boolean).at(-1);
  return last ?? headers.get("x-real-ip")?.trim() ?? "unknown";
}

export function createUnlock(o: { maxGlobal?: number; maxClients?: number } = {}): Unlock {
  const maxGlobal = o.maxGlobal ?? 200;
  const maxClients = o.maxClients ?? 1000;
  const byClient = new Map<string, number[]>();
  let global: number[] = [];
  return {
    attempt(given, code, secret, nowMs, client) {
      global = global.filter((t) => nowMs - t < WINDOW_MS);
      for (const [k, v] of byClient) {
        const kept = v.filter((t) => nowMs - t < WINDOW_MS);
        if (kept.length === 0) byClient.delete(k);
        else byClient.set(k, kept);
      }
      const key = byClient.has(client) || byClient.size < maxClients ? client : "overflow";
      const mine = byClient.get(key) ?? [];
      // Locked out: even the right code waits, or the limit would only slow a guesser down by one request.
      if (mine.length >= MAX_PER_CLIENT || global.length >= maxGlobal) return { ok: false, message: "Too many wrong codes. Wait about ten minutes and try again." };
      if (!codeMatches(given, code)) {
        mine.push(nowMs);
        byClient.set(key, mine);
        global.push(nowMs);
        return { ok: false, message: "That is not the access code." };
      }
      return { ok: true, token: makeSession(code, secret, Math.floor(nowMs / 1000)), maxAgeSec: SESSION_SECONDS };
    },
  };
}
