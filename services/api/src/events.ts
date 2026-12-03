// The append-only event log every view (timeline, money flow) is built from. In phase 2 the same events
// come from the Hedera mirror node; the shape (BoardEvent) stays the same.
import type { BoardEvent, BoardEventType } from "@pcbx/core";
import type { Db } from "./db.ts";

type Listener = (e: BoardEvent) => void;
const listeners = new WeakMap<Db, Set<Listener>>();

export function appendEvent(db: Db, type: BoardEventType, jobId: number, data: Record<string, unknown>): BoardEvent {
  const ts = Math.floor(Date.now() / 1000);
  const r = db.prepare("INSERT INTO events (type, job_id, data, ts) VALUES (?, ?, ?, ?)").run(type, jobId, JSON.stringify(data), ts);
  const e: BoardEvent = { seq: Number(r.lastInsertRowid), type, jobId, data, ts };
  for (const fn of listeners.get(db) ?? []) fn(e);
  return e;
}

// All events after sinceSeq, in order. Pass a limit to page (the HTTP route does; in-process callers don't).
export function eventsSince(db: Db, sinceSeq: number, limit?: number): BoardEvent[] {
  const rows =
    limit === undefined
      ? db.prepare("SELECT seq, type, job_id, data, ts FROM events WHERE seq > ? ORDER BY seq").all(sinceSeq)
      : db.prepare("SELECT seq, type, job_id, data, ts FROM events WHERE seq > ? ORDER BY seq LIMIT ?").all(sinceSeq, limit);
  return rows.map((r) => ({
    seq: Number(r.seq),
    type: r.type as BoardEventType,
    jobId: Number(r.job_id),
    data: JSON.parse(String(r.data)) as Record<string, unknown>,
    ts: Number(r.ts),
  }));
}

// Subscribe to new events (used by the SSE stream). Returns an unsubscribe function.
export function onEvent(db: Db, fn: Listener): () => void {
  const set = listeners.get(db) ?? new Set<Listener>();
  listeners.set(db, set);
  set.add(fn);
  return () => set.delete(fn);
}
