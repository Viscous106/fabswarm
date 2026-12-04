"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef, useState } from "react";

// Keeps the page current. The API's SSE stream (GET /events/stream) has no CORS headers, so the browser reads it
// through this site's own /api/events proxy. Every event refreshes the server-rendered page, so what you see is
// always what the API says, never a client-side copy that could drift.
const EVENT_TYPES = [
  "JobPosted", "Committed", "Revealed", "Scored", "Finalized", "Refunded", "PrintStarted", "PrintDone", "Payment", "QuoteLog",
] as const;

type Status = "connecting" | "live" | "offline";

export function LiveRefresh({ since }: { since: number }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("connecting");
  const [last, setLast] = useState<{ text: string; n: number } | null>(null);
  const start = useRef(since); // the stream resumes where the first render left off; reconnects use Last-Event-ID

  useEffect(() => {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let lastSeq = start.current;
    let delay = 1000;
    let stopped = false;
    let count = 0;

    const open = () => {
      source = new EventSource(`/api/events?since=${lastSeq}`);
      source.onopen = () => {
        delay = 1000;
        setStatus("live");
      };
      source.onerror = () => {
        setStatus("offline");
        // A refused or failed connection is not retried by the browser; reopen it ourselves, backing off.
        if (source && source.readyState === EventSource.CLOSED && !stopped) {
          source.close();
          retry = setTimeout(open, delay);
          delay = Math.min(delay * 2, 15000);
        }
      };
      for (const type of EVENT_TYPES) {
        source.addEventListener(type, (ev) => {
          const m = ev as MessageEvent<string>;
          let jobId: number | null = null;
          try {
            const e = JSON.parse(m.data) as { seq?: unknown; jobId?: unknown };
            if (typeof e.seq === "number" && e.seq > lastSeq) lastSeq = e.seq;
            if (typeof e.jobId === "number" && e.jobId > 0) jobId = e.jobId;
          } catch {
            // an unreadable event still means "something changed": refresh anyway
          }
          count += 1;
          setLast({ text: jobId === null ? type : `${type}, job ${jobId}`, n: count });
          clearTimeout(refresh);
          refresh = setTimeout(() => startTransition(() => router.refresh()), 250);
        });
      }
    };
    open();

    return () => {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(refresh);
      source?.close();
    };
  }, [router]);

  return (
    <p className="live" data-status={status} aria-live="polite">
      <span key={last?.n ?? 0} className={last ? "live__dot live__dot--pulse" : "live__dot"} aria-hidden="true" />
      <span>
        {status === "live" ? "live" : status === "offline" ? "reconnecting" : "connecting"}
        {last ? `: ${last.text}` : ""}
      </span>
    </p>
  );
}
