import Link from "next/link";
import { formatUtc } from "../../lib/format.ts";
import { formatHbar } from "../../lib/money.ts";
import type { RunState } from "../../lib/control/autopilot.ts";
import { ActionForm, type ServerAction } from "./ActionForm.tsx";
import { RunWatcher } from "./RunWatcher.tsx";

const STATUS: Record<RunState["status"], string> = { running: "running", done: "finished", stopped: "stopped", failed: "failed" };

export function AutopilotPanel({ run, csrf, stop }: { run: RunState | null; csrf: string; stop: ServerAction }) {
  if (!run) return null;
  return (
    <section className="section" aria-labelledby="autopilot-heading">
      <RunWatcher active={run.status === "running"} />
      <div className="section__head">
        <h2 className="heading" id="autopilot-heading">
          Autopilot run {run.id}
        </h2>
        <p className={`ctl-runstate ctl-runstate--${run.status}`}>{STATUS[run.status]}</p>
      </div>
      <p className="small muted">
        {formatHbar(run.params.bountyTinybar)} HBAR bounty, {run.params.windowMinutes} min per window.{" "}
        {run.jobId !== null ? <Link href={`/control?job=${run.jobId}`}>Open job {run.jobId} here</Link> : null}
      </p>
      <ol className="ctl-steps" aria-live="polite">
        {run.steps.map((s, i) => (
          <li key={i} className={`ctl-steps__row ctl-steps__row--${s.tone}`}>
            <time className="num muted small">{formatUtc(s.at)}</time>
            <span>{s.text}</span>
          </li>
        ))}
        {run.status === "running" ? (
          <li className="ctl-steps__row ctl-steps__row--wait">
            <span className="ctl-spinner" aria-hidden="true" />
            <span className="muted">Working</span>
          </li>
        ) : null}
      </ol>
      {run.status === "running" ? <ActionForm csrf={csrf} action={stop} label="Stop after this step" tone="quiet" /> : null}
    </section>
  );
}
