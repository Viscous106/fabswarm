import Link from "next/link";
import { jobClock, countdownText } from "../../lib/control/clock.ts";
import { quoteRows } from "../../lib/control/quoteTable.ts";
import { formatUtc } from "../../lib/format.ts";
import { describeAddress, normalizeAccount } from "../../lib/names.ts";
import type { JobPage } from "../../lib/loaders.ts";
import { Hash } from "../Hash.tsx";
import { Hbar } from "../Hbar.tsx";
import { PartyName } from "../PartyName.tsx";
import { PhaseStrip } from "../PhaseStrip.tsx";
import { StateChip } from "../StateChip.tsx";
import { Timeline } from "../Timeline.tsx";
import { ActionForm, type ServerAction } from "./ActionForm.tsx";
import { Countdown } from "./Countdown.tsx";
import { QuoteTable } from "./QuoteTable.tsx";

export interface JobActions {
  finalize: ServerAction;
  refund: ServerAction;
  quotes: ServerAction;
  pay: ServerAction;
  release?: ServerAction; // escrow: release the print's lock after PrintDone
  rate?: ServerAction; // ratings: the client rates the manufacturer and the winner
}

const NEXT: Record<string, string> = {
  commit: "Designers are committing: each posts a hash of its layout, so nobody can copy another's.",
  reveal: "Designers are revealing their layouts. A layout that does not match its commitment is rejected.",
  scoring: "Each designer pays the verifier a fee; the verifier runs the same KiCad checks on every layout and posts a score.",
};

// publicSite: the access-code site, where quotes, paying and printing are refused (the manufacturers run on the team's own machine), so they are not offered.
export function JobPanel({ page, nowMs, csrf, actions, publicSite = false }: { page: JobPage; nowMs: number; csrf: string; actions: JobActions; publicSite?: boolean }) {
  const { job, receipts, winnerReport, winnerReportHash, names, steps } = page;
  const jobId = String(job.jobId);
  const nowSec = Math.floor(nowMs / 1000);
  const posted = steps.find((s) => s.kind === "posted")?.at;
  const clock = jobClock(job, nowSec, posted === undefined ? {} : { postedAt: posted });
  const rows = quoteRows(receipts, job.state);
  const board = winnerReport ? { features: winnerReport.report.features, reportHash: winnerReportHash, verified: winnerReport.verified } : null;
  const designers = [...new Set([...job.commits, ...job.reveals.map((r) => r.designer), ...job.scores.map((s) => s.designer)].map(normalizeAccount))];
  const done = job.prints.find((p) => p.type === "PrintDone");
  const started = job.prints.find((p) => p.type === "PrintStarted");
  const quoting = job.state === "Finalized";

  return (
    <section className="section ctl-job" aria-labelledby="job-heading">
      <div className="section__head">
        <div className="titlerow">
          <h2 className="heading" id="job-heading">
            Job {job.jobId}
          </h2>
          <StateChip state={job.state} />
          <span className="muted">
            bounty <Hbar tinybars={job.bounty} />
          </span>
        </div>
        <p className="small">
          <Link href={`/jobs/${job.jobId}`}>Timeline and proofs</Link> <Link href="/flow">Money flow</Link>
        </p>
      </div>

      <PhaseStrip job={job} />

      {clock.stage === "commit" || clock.stage === "reveal" || clock.stage === "scoring" ? (
        <div className="ctl-stage">
          <Countdown label={clock.label} deadline={clock.deadline!} serverNowMs={nowMs} windowSeconds={clock.windowSeconds} />
          <p className="ctl-next">{NEXT[clock.stage]}</p>
        </div>
      ) : clock.stage === "closed" ? (
        <p className="ctl-next">
          <strong>The score window closed at {formatUtc(job.scoreDl)} UTC.</strong>{" "}
          {clock.canFinalize ? "A layout passed. Finalize pays the bounty to the smallest passing board." : "No layout passed, so the bounty can be refunded."}
        </p>
      ) : (
        <p className="ctl-next">
          {job.state === "Finalized"
            ? publicSite
              ? "Finalized. Quotes, paying and printing run on the team's own machine, not on this public site."
              : "Finalized. Ask the manufacturers for quotes, then pay one that verifies."
            : job.state === "Printing"
              ? "Paid. The manufacturer is printing."
              : job.state === "Done"
                ? "Printed. The proof of every step is in the timeline."
                : "Refunded: no layout passed, so there is nothing to print."}
        </p>
      )}

      <div className="ctl-designers" aria-label="Designers on this job">
        {designers.length === 0 ? (
          <p className="muted">No designer has committed yet.</p>
        ) : (
          designers.map((d) => {
            const reveal = job.reveals.find((r) => normalizeAccount(r.designer) === d);
            const score = job.scores.find((s) => normalizeAccount(s.designer) === d);
            const won = job.winner !== null && normalizeAccount(job.winner) === d;
            return (
              <div key={d} className="ctl-designer">
                <PartyName party={describeAddress(names, d)} />
                <ol className="ctl-designer__steps">
                  <li className="ctl-designer__step ctl-designer__step--on">committed</li>
                  <li className={reveal ? "ctl-designer__step ctl-designer__step--on" : "ctl-designer__step"}>revealed{reveal ? ` (${reveal.order})` : ""}</li>
                  <li className={score ? "ctl-designer__step ctl-designer__step--on" : "ctl-designer__step"}>
                    {score ? (score.pass ? `scored: passed, ${score.areaMm2} mm²` : "scored: did not pass") : "not scored"}
                  </li>
                </ol>
                {score ? <Hash value={score.reportHash} file label="report hash" /> : null}
                {won ? <span className="badge badge--cheapest">winner</span> : null}
              </div>
            );
          })
        )}
      </div>

      {clock.stage !== "settled" ? (
        <div className="ctl-controls">
          <ActionForm
            csrf={csrf} action={actions.finalize} fields={{ jobId }} label="Finalize" pendingLabel="Finalizing…" tone="primary"
            disabled={!clock.canFinalize}
            whyDisabled={
              clock.canRefund
                ? "No layout passed, so there is nothing to finalize. Refund the bounty instead."
                : clock.stage === "closed"
                  ? undefined
                  : `Opens when the score window closes${clock.deadline ? ` at ${formatUtc(job.scoreDl)} UTC (in ${countdownText(job.scoreDl - nowSec)})` : ""}.`
            }
          />
          {clock.canRefund ? <ActionForm csrf={csrf} action={actions.refund} fields={{ jobId }} label="Refund bounty" tone="default" /> : null}
        </div>
      ) : null}

      {!publicSite && (job.state === "Finalized" || job.state === "Printing" || job.state === "Done") ? (
        <div className="ctl-quotes-block">
          <h3 className="subheading">Quotes</h3>
          <ActionForm
            csrf={csrf} action={actions.quotes} fields={{ jobId }} label={rows.length ? "Ask again" : "Get quotes"} pendingLabel="Asking…"
            tone={rows.length ? "quiet" : "primary"} disabled={!quoting} whyDisabled="Quotes are only asked for after finalizing, before the print is paid."
          />
          {rows.length === 0 ? (
            <p className="muted">No quotes yet. Each listed manufacturer is asked for a price, and its answer is recomputed from its own rate card.</p>
          ) : (
            <QuoteTable rows={rows} jobId={job.jobId} csrf={csrf} pay={actions.pay} board={board} />
          )}
        </div>
      ) : null}

      {started || done ? (
        <div className="ctl-print" aria-live="polite">
          <h3 className="subheading">Print</h3>
          <p>
            {started ? <PartyName party={describeAddress(names, started.manufacturer)} /> : null}{" "}
            {done ? <strong>finished.</strong> : <strong>is printing.</strong>}
          </p>
          {done && !publicSite && started ? (
            <PrintFollowUp
              jobId={jobId} csrf={csrf} actions={actions} manufacturer={describeAddress(names, started.manufacturer).name}
              lock={page.trust?.locks.find((l) => normalizeAccount(l.payee) === normalizeAccount(started.manufacturer)) ?? null}
              escrowOn={Boolean(page.trust?.escrowAddress)} ratingsOn={Boolean(page.trust?.ratingsAddress)}
            />
          ) : null}
          {done ? (
            <div className="ctl-photo">
              <p className="small muted">
                The manufacturer recorded this hash when the print finished. A simulated mill (phase 1) records the hash of its fab manifest; a real mill (phase 4) records a photo of the board.
              </p>
              <Hash value={done.ref} file label="print record hash" />
            </div>
          ) : null}
        </div>
      ) : null}

      <details className="ctl-details">
        <summary>Timeline and proofs for job {job.jobId}</summary>
        <Timeline steps={steps} />
      </details>
    </section>
  );
}

// After PrintDone: release the escrowed payment (the money moves to the manufacturer only now) and rate the job on chain.
// Shown only where they apply: a lock still open for this manufacturer; a Ratings contract configured and a named manufacturer.
function PrintFollowUp(p: {
  jobId: string; csrf: string; actions: JobActions; manufacturer: string | null;
  lock: { lockId: number; state: string } | null; escrowOn: boolean; ratingsOn: boolean;
}) {
  const open = p.lock !== null && p.lock.state !== "Released" && p.lock.state !== "Refunded";
  return (
    <div className="ctl-controls">
      {p.escrowOn && p.actions.release && p.lock ? (
        open ? (
          <ActionForm csrf={p.csrf} action={p.actions.release} fields={{ jobId: p.jobId }} label="Release payment" pendingLabel="Releasing…" tone="primary" />
        ) : (
          <p className="small muted">Escrow lock {p.lock.lockId}: {p.lock.state.toLowerCase()}.</p>
        )
      ) : null}
      {p.ratingsOn && p.actions.rate && p.manufacturer ? (
        <>
          <ActionForm
            csrf={p.csrf} action={p.actions.rate} fields={{ jobId: p.jobId, manufacturer: p.manufacturer, manufacturerScore: "5", designerScore: "5" }}
            label="Rate 5/5: delivered as quoted" pendingLabel="Rating…" tone="default"
          />
          <ActionForm
            csrf={p.csrf} action={p.actions.rate} fields={{ jobId: p.jobId, manufacturer: p.manufacturer, manufacturerScore: "2", designerScore: "5" }}
            label="Rate the print 2/5: a problem" pendingLabel="Rating…" tone="quiet"
          />
        </>
      ) : null}
    </div>
  );
}
