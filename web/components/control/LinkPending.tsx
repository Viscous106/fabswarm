"use client";

import { useLinkStatus } from "next/link";

// Inside a <Link>: says "opening…" while that link's navigation is pending. A control-panel page takes 3-6 s to render on the
// hosted site, and a link that only changes ?job= does not show app/control/loading.tsx, so without this a click looked dead
// (6 Dec test, ISS-007).
export function LinkPending({ label = "opening…" }: { label?: string }) {
  const { pending } = useLinkStatus();
  return pending ? (
    <span className="ctl-pending" role="status">
      {label}
    </span>
  ) : null;
}
