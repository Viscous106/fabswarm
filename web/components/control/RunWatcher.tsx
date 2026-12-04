"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect } from "react";

// While the autopilot runs, some of what it waits for (a window closing) is not an event on the board, so the
// board's live stream stays quiet. Refreshing the server-rendered page every 2 s shows its steps as they happen.
export function RunWatcher({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => startTransition(() => router.refresh()), 2000);
    return () => clearInterval(id);
  }, [active, router]);
  return null;
}
