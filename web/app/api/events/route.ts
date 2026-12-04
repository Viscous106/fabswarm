// The API sends no CORS headers, so the browser cannot open its SSE stream (GET /events/stream) directly.
// This route is the same-origin proxy: it opens the stream server-side and hands the bytes through untouched.
// `?since=N` (or the browser's Last-Event-ID on reconnect) says where to resume; the API replays only what follows.
import { config } from "../../../lib/server.ts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SEQ = /^\d+$/;

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const lastEventId = request.headers.get("last-event-id");
  const querySince = url.searchParams.get("since");
  // On a reconnect the browser knows better than the page that opened the stream.
  const since = lastEventId && SEQ.test(lastEventId) ? lastEventId : querySince && SEQ.test(querySince) ? querySince : null;

  let upstream: Response;
  try {
    upstream = await fetch(`${config.apiUrl}/events/stream${since === null ? "" : `?since=${since}`}`, {
      headers: { accept: "text/event-stream" },
      cache: "no-store",
      signal: request.signal, // the browser leaving closes the API's stream too
    });
  } catch {
    return Response.json({ code: "API_UNAVAILABLE" }, { status: 502 });
  }
  if (!upstream.ok || upstream.body === null) return Response.json({ code: "API_ERROR" }, { status: 502 });

  // The API says nothing until an event happens (or its 15 s ping), and the browser's EventSource only counts as
  // open once bytes arrive. A comment line is ignored by EventSource and flushes the headers at once.
  const reader = upstream.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(": connected\n\n"));
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });

  return new Response(body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      // no-transform keeps proxies and compression from buffering the stream
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
