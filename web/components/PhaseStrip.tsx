import type { JobView } from "@fabswarm/core";
import { formatUtc } from "../lib/format.ts";
import { phases } from "../lib/phases.ts";

// The job's states in order, the current one marked, each commit/reveal/score window with the time it closes.
export function PhaseStrip({ job }: { job: JobView }) {
  return (
    <ol className="phases" aria-label="Job states">
      {phases(job).map((p) => (
        <li
          key={p.name}
          className={p.status === "passed" ? "phase phase--passed" : "phase"}
          aria-current={p.status === "current" ? "step" : undefined}
        >
          <span className="phase__name">{p.name}</span>
          {p.closes !== null ? (
            <span className="small muted num" title={`${formatUtc(p.closes, true)} UTC`}>
              closes {formatUtc(p.closes)}
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
