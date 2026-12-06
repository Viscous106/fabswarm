import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ApiDown, Empty } from "../../../components/Empty.tsx";
import { Hash } from "../../../components/Hash.tsx";
import { Hbar } from "../../../components/Hbar.tsx";
import { Icon } from "../../../components/Icons.tsx";
import { PartyName } from "../../../components/PartyName.tsx";
import { PhaseStrip } from "../../../components/PhaseStrip.tsx";
import { ReceiptCard } from "../../../components/ReceiptCard.tsx";
import { StateChip } from "../../../components/StateChip.tsx";
import { BoardCard } from "../../../components/BoardCard.tsx";
import { Timeline } from "../../../components/Timeline.tsx";
import { TrustPanel } from "../../../components/TrustPanel.tsx";
import { describeAddress } from "../../../lib/names.ts";
import { describeOrder, describeSpec } from "../../../lib/order.ts";
import { quoteHeadline } from "../../../lib/quotes.ts";
import { config, guard, loaders } from "../../../lib/server.ts";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return { title: `Job ${id}` };
}

export default async function JobPage({ params }: Props) {
  const { id } = await params;
  if (!/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))) notFound();
  const r = await guard(() => loaders.loadJob(Number(id)));
  if (r.down) {
    return (
      <div className="page wrap">
        <ApiDown apiUrl={config.apiUrl} problem={r.problem} />
      </div>
    );
  }
  if (r.value === null) notFound();
  const { job, order, limits, steps, receipts, winnerReport, winnerReportHash, names, trust, trustNote } = r.value;

  const board = winnerReport
    ? { features: winnerReport.report.features, reportHash: winnerReportHash, verified: winnerReport.verified }
    : null;
  const headline = quoteHeadline(receipts);
  // The revealed boards, drawn from their files; a failure here only hides the gallery, never the job.
  const gallery = await loaders.loadGallery(job.jobId).catch(() => null);

  return (
    <div className="page wrap">
      <header className="page__head">
        <Link className="backlink" href="/#jobs">
          All jobs
        </Link>
        <p className="eyebrow enter" style={{ ["--i" as string]: 0 }}>
          Job board
        </p>
        <div className="titlerow enter" style={{ ["--i" as string]: 1 }}>
          <h1 className="title">Job {job.jobId}</h1>
          <StateChip state={job.state} />
        </div>
      </header>

      <div className="book-layout">
        <div>
          {gallery && gallery.cards.length > 0 ? (
            <section className="panel enter" style={{ ["--i" as string]: 2 }} id="boards" aria-labelledby="boards-heading">
              <h2 className="panel-title" id="boards-heading">
                The boards
              </h2>
              <p className="panel-help">
                Every layout revealed for this job, drawn from its own KiCad file (re-hashed first).{" "}
                {gallery.winners > 0 ? "The winner is first." : "No winner yet."} <Link href="/boards">All boards</Link>
              </p>
              <div className="bc-grid bc-grid--job">
                {gallery.cards.map((c) => (
                  <BoardCard key={c.entry.layoutHash} entry={c.entry} art={c.art} missing={c.missing} />
                ))}
              </div>
            </section>
          ) : null}
          <section className="panel enter" style={{ ["--i" as string]: 2 }} id="quotes" aria-labelledby="quotes-heading">
            <h2 className="panel-title" id="quotes-heading">
              <span className="step-num" aria-hidden="true">
                1
              </span>
              Quote check
            </h2>
            {receipts.length === 0 ? (
              <Empty title="No quotes yet">
                {job.state === "Refunded" ? (
                  <p>No layout passed, so the bounty went back to the client and there is no board to print.</p>
                ) : (
                  <p>
                    Once the job is finalized, the client agent asks every listed manufacturer for a quote and recomputes each price from that manufacturer&apos;s own
                    rate card. Every verdict it signs appears here.
                  </p>
                )}
              </Empty>
            ) : (
              <>
                {headline ? <p className="panel-help">{headline}</p> : null}
                <div className="receipts">
                  {receipts.map((rc) => (
                    <ReceiptCard key={rc.seq} r={rc} board={board} />
                  ))}
                </div>
              </>
            )}
          </section>

          {trust || trustNote ? (
            <section className="panel" aria-labelledby="trust-heading">
              <h2 className="panel-title" id="trust-heading">
                On-chain trust
              </h2>
              <TrustPanel trust={trust} note={trustNote} names={names} now={Math.floor(Date.now() / 1000)} />
            </section>
          ) : null}

          <section className="panel" aria-labelledby="timeline-heading">
            <h2 className="panel-title" id="timeline-heading">
              <span className="step-num" aria-hidden="true">
                2
              </span>
              Timeline
            </h2>
            <p className="panel-help">One step per change, oldest first, with the proof for each: a hash you can re-hash, a ledger transaction, or a command to re-run.</p>
            {steps.length === 0 ? (
              <Empty title="Nothing has happened yet">
                <p>Designers commit to a layout before the commit deadline. Each step shows up here with its proof as it happens.</p>
              </Empty>
            ) : (
              <Timeline steps={steps} />
            )}
          </section>
        </div>

        <aside className="summary summary--sticky enter" style={{ ["--i" as string]: 3 }} aria-labelledby="summary-h">
          <h2 id="summary-h">Job summary</h2>
          <dl className="job-facts">
            <div className="facts__item">
              <dt>Client</dt>
              <dd>
                <PartyName party={describeAddress(names, job.client)} />
              </dd>
            </div>
            <div className="facts__item">
              <dt>Order</dt>
              <dd>{order ? describeOrder(order) : <span className="muted">draft unreadable</span>}</dd>
            </div>
            <div className="facts__item">
              <dt>Board spec</dt>
              <dd>{limits ? describeSpec(limits) : <span className="muted">draft unreadable</span>}</dd>
            </div>
            <div className="facts__item">
              <dt>Draft</dt>
              <dd>
                <Hash value={job.draftHash} file label="draft hash" />
              </dd>
            </div>
            <div className="facts__item">
              <dt>Rules</dt>
              <dd>
                <Hash value={job.rulesHash} file label="rules hash" />
              </dd>
            </div>
            <div className="facts__item">
              <dt>Winner</dt>
              <dd>
                {job.winner ? (
                  <>
                    <PartyName party={describeAddress(names, job.winner)} />
                    {winnerReport ? <span className="muted num"> {winnerReport.report.features.areaMm2} mm&sup2;</span> : null}
                  </>
                ) : (
                  <span className="muted">{job.state === "Refunded" ? "none, refunded" : "not decided"}</span>
                )}
              </dd>
            </div>
            <div className="facts__item facts__item--total">
              <dt>Bounty</dt>
              <dd>
                <Hbar tinybars={job.bounty} />
              </dd>
            </div>
          </dl>
          <PhaseStrip job={job} />
          <div className="summary__actions">
            <Link className="btn btn-primary btn-block" href={`/control?job=${job.jobId}`}>
              Drive this job <Icon name="arrow" />
            </Link>
            <Link className="btn btn-ghost btn-block" href="/flow">
              Money flow
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
