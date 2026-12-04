"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef, useState } from "react";
import { clockOffsetMs, countdownText, secondsLeft } from "../../lib/control/clock.ts";

// A countdown that follows the server's clock. The server sends its time when it rendered the page; the browser keeps
// the difference to its own clock, so a wrong browser clock changes nothing. At zero it asks the page to refresh once,
// so the Finalize button (decided on the server) can turn on.
export function Countdown({ label, deadline, serverNowMs, windowSeconds }: { label: string; deadline: number; serverNowMs: number; windowSeconds: number | null }) {
  const router = useRouter();
  const offset = useRef<number | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const refreshed = useRef(false);

  useEffect(() => {
    offset.current = clockOffsetMs(serverNowMs / 1000, Date.now());
    refreshed.current = false;
    const tick = () => {
      const s = secondsLeft(deadline, Date.now() + (offset.current ?? 0));
      setLeft(s);
      if (s <= 0 && !refreshed.current) {
        refreshed.current = true;
        setTimeout(() => startTransition(() => router.refresh()), 600);
      }
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [deadline, serverNowMs, router]);

  const shown = left ?? Math.max(0, Math.ceil(deadline - serverNowMs / 1000));
  const frac = windowSeconds && windowSeconds > 0 ? Math.min(1, Math.max(0, 1 - shown / windowSeconds)) : null;
  return (
    <div className="ctl-clock" role="timer" aria-label={`${label} ${countdownText(shown)}`}>
      <p className="ctl-clock__label">{label}</p>
      <p className="ctl-clock__time num" suppressHydrationWarning>
        {countdownText(shown)}
      </p>
      {frac !== null ? (
        <div className="ctl-clock__rail" aria-hidden="true">
          <span className="ctl-clock__pad" style={{ left: `${frac * 100}%` }} />
        </div>
      ) : null}
    </div>
  );
}
