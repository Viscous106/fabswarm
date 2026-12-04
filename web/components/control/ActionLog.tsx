import Link from "next/link";
import { formatUtc } from "../../lib/format.ts";
import type { LogEntry } from "../../lib/control/service.ts";
import { TxLink } from "../TxLink.tsx";

// What the panel did, newest first, with the references a stranger can look up: the ledger transaction or payment
// reference, and links to the job's proofs and the money flow.
export function ActionLog({ entries }: { entries: LogEntry[] }) {
  return (
    <section className="section" aria-labelledby="log-heading">
      <h2 className="heading" id="log-heading">
        Last actions
      </h2>
      {entries.length === 0 ? (
        <p className="muted">Nothing yet. Every click on this page, and every step of the autopilot, is listed here with its reference.</p>
      ) : (
        <ol className="ctl-log">
          {entries.map((e) => (
            <li key={e.id} className={`ctl-log__row${e.ok ? "" : " ctl-log__row--bad"}`}>
              <time className="num muted small" title={`${formatUtc(e.at, true)} UTC`}>
                {formatUtc(e.at)}
              </time>
              <div>
                <p>
                  <strong>{e.action}</strong>
                  {e.via === "autopilot" ? <span className="badge badge--via"> autopilot</span> : null}
                  {e.ok ? null : <span className="ctl-log__failed"> failed</span>}
                </p>
                <p className="small">{e.message}</p>
                <p className="small muted ctl-log__refs">
                  {e.refs.map((r) => (
                    <span key={r.label + r.value}>
                      {r.label} <span className="mono"><TxLink tx={r.value} /></span>{" "}
                    </span>
                  ))}
                  {e.jobId !== null ? (
                    <>
                      <Link href={`/jobs/${e.jobId}`}>job {e.jobId}, timeline and proofs</Link> <Link href="/flow">money flow</Link>
                    </>
                  ) : null}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
