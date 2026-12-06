// HTTP surface of the job board, the event log (JSON and server-sent events) and the signed quote logs.
// Bodies are validated with zod; board rule violations come back as 409 { code } from BoardError.
import { Hex32, QuoteLogEntry, quoteLogDigest, type Address, type BoardEvent, type JobBoardPort } from "@fabswarm/core";
import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { verifyMessage } from "viem";
import { z } from "zod";
import { tx, type Db } from "./db.ts";
import { ApiError } from "./errors.ts";
import { appendEvent, eventsSince, onEvent } from "./events.ts";

const EVENTS_PAGE = 1000;
const EVENTS_MAX = 5000;
const UINT32 = 4_294_967_295; // the contract stores areaMm2 as uint32
const uint = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/) as unknown as z.ZodType<Address>;

const PostJob = z.strictObject({
  client: Addr, draftHash: Hex32, rulesHash: Hex32, bounty: uint.min(1), commitDl: uint, revealDl: uint, scoreDl: uint,
});
const Commit = z.strictObject({ designer: Addr, commitment: Hex32 });
const Reveal = z.strictObject({ designer: Addr, layoutHash: Hex32, salt: Hex32 });
const Score = z.strictObject({ designer: Addr, pass: z.boolean(), areaMm2: uint.max(UINT32), reportHash: Hex32, verifier: Addr });
const Caller = z.strictObject({ caller: Addr });
const Printing = z.strictObject({ manufacturer: Addr, paymentRef: z.string().min(1).max(200) });
const Done = z.strictObject({ manufacturer: Addr, photoHash: Hex32 });
const QuoteLogBody = z.strictObject({ ...QuoteLogEntry.shape, signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) });

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let b: unknown;
  try {
    b = await c.req.json();
  } catch {
    throw new ApiError(400, "BAD_JSON");
  }
  const r = schema.safeParse(b);
  if (!r.success) throw new ApiError(400, "BAD_REQUEST");
  return r.data;
}

function jobId(c: Context): number {
  const raw = c.req.param("id") ?? "";
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new ApiError(400, "BAD_REQUEST");
  return Number(raw);
}

export function registerJobRoutes(app: Hono, db: Db, board: JobBoardPort): void {
  app.post("/jobs", async (c) => c.json(await board.postJob(await parse(c, PostJob))));
  app.get("/jobs", async (c) => c.json(await board.listJobs()));
  app.get("/jobs/:id", async (c) => c.json(await board.getJob(jobId(c))));
  app.post("/jobs/:id/commit", async (c) => c.json(await board.commit({ jobId: jobId(c), ...(await parse(c, Commit)) })));
  app.post("/jobs/:id/reveal", async (c) => c.json(await board.reveal({ jobId: jobId(c), ...(await parse(c, Reveal)) })));
  app.post("/jobs/:id/score", async (c) => c.json(await board.postScore({ jobId: jobId(c), ...(await parse(c, Score)) })));
  app.post("/jobs/:id/finalize", async (c) => c.json(await board.finalize({ jobId: jobId(c), ...(await parse(c, Caller)) })));
  app.post("/jobs/:id/refund", async (c) => c.json(await board.refund({ jobId: jobId(c), ...(await parse(c, Caller)) })));
  app.post("/jobs/:id/printing", async (c) => c.json(await board.markPrinting({ jobId: jobId(c), ...(await parse(c, Printing)) })));
  app.post("/jobs/:id/done", async (c) => c.json(await board.markDone({ jobId: jobId(c), ...(await parse(c, Done)) })));

  // One page of the log (default 1000, at most 5000 rows); page on by passing the last seq as ?since.
  app.get("/events", (c) => c.json(eventsSince(db, sinceOf(c), limitOf(c))));

  // Live updates for the website: replays every page after ?since (or Last-Event-ID), then pushes new ones.
  app.get("/events/stream", (c) =>
    streamSSE(c, async (stream) => {
      let since = sinceOf(c);
      const queue: BoardEvent[] = [];
      let wake: (() => void) | undefined;
      const off = onEvent(db, (e) => {
        queue.push(e);
        wake?.();
      });
      stream.onAbort(() => {
        off();
        wake?.();
      });
      // A first line at once: a client that is already up to date otherwise gets no byte until the first 15 s ping, and a proxy
      // (the website's /api/events, a Cloudflare tunnel) holds back even the response headers until then: the site said
      // "connecting" for 16 s on every page (6 Dec).
      await stream.writeSSE({ event: "ping", data: "" });
      const send = async (e: BoardEvent) => {
        if (e.seq <= since) return;
        await stream.writeSSE({ id: String(e.seq), event: e.type, data: JSON.stringify(e) });
        since = e.seq;
      };
      for (;;) {
        const page = eventsSince(db, since, EVENTS_PAGE);
        for (const e of page) await send(e);
        if (page.length < EVENTS_PAGE) break;
      }
      while (!stream.aborted) {
        if (queue.length === 0) {
          await new Promise<void>((r) => {
            wake = r;
            setTimeout(r, 15_000);
          });
          if (queue.length === 0 && !stream.aborted) await stream.writeSSE({ event: "ping", data: "" });
        }
        while (queue.length > 0) await send(queue.shift()!);
      }
    }),
  );

  // The client agent's signed verdict on a quote (HLD §6.6). The signature covers quoteLogDigest(entry) and is
  // stored with the entry, so anyone reading the log can re-verify it; each signature is accepted once.
  app.post("/logs/quote", async (c) => {
    const { signature, ...entry } = await parse(c, QuoteLogBody);
    await board.getJob(entry.jobId); // 404 NO_JOB
    const sig = signature.toLowerCase() as `0x${string}`;
    const ok = await verifyMessage({ address: entry.signer, message: { raw: quoteLogDigest(entry) }, signature: sig }).catch(() => false);
    if (!ok) throw new ApiError(401, "BAD_SIGNATURE");
    const seq = tx(db, () => {
      if (db.prepare("SELECT 1 FROM quote_logs WHERE signature = ?").get(sig)) throw new ApiError(409, "DUPLICATE_LOG");
      const e = appendEvent(db, "QuoteLog", entry.jobId, { ...entry, signature: sig });
      db.prepare("INSERT INTO quote_logs (signature, seq) VALUES (?, ?)").run(sig, e.seq);
      return e.seq;
    });
    return c.json({ txRef: `E-${seq}` });
  });
}

function sinceOf(c: Context): number {
  const raw = c.req.query("since") ?? c.req.header("last-event-id") ?? "0";
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) throw new ApiError(400, "BAD_REQUEST");
  return n;
}

function limitOf(c: Context): number {
  const raw = c.req.query("limit");
  if (raw === undefined) return EVENTS_PAGE;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > EVENTS_MAX) throw new ApiError(400, "BAD_REQUEST");
  return n;
}
