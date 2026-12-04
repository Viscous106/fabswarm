import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ApiDown, Empty } from "../../../components/Empty.tsx";
import { Hash } from "../../../components/Hash.tsx";
import { Hbar } from "../../../components/Hbar.tsx";
import { PartyName } from "../../../components/PartyName.tsx";
import { PhaseStrip } from "../../../components/PhaseStrip.tsx";
import { ReceiptCard } from "../../../components/ReceiptCard.tsx";
import { StateChip } from "../../../components/StateChip.tsx";
import { Timeline } from "../../../components/Timeline.tsx";
import { describeAddress } from "../../../lib/names.ts";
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
  if (r.down) return <ApiDown apiUrl={config.apiUrl} />;
  if (r.value === null) notFound();
  const { job, steps, receipts, winnerReport, winnerReportHash, names } = r.value;

  const board = winnerReport
    ? { features: winnerReport.report.features, reportHash: winnerReportHash, verified: winnerReport.verified }
    : null;
  const headline = quoteHeadline(receipts);

  return (
    <>
      <header className="page__head">
        <Link className="backlink" href="/">
          All jobs
        </Link>
        <div className="titlerow">
          <h1 className="title">Job {job.jobId}</h1>
          <StateChip state={job.state} />
        </div>
        <dl className="job-facts">
          <div className="facts__item">
            <dt className="facts__label">Bounty</dt>
            <dd>
              <Hbar tinybars={job.bounty} />
            </dd>
          </div>
          <div className="facts__item">
            <dt className="facts__label">Client</dt>
            <dd>
              <PartyName party={describeAddress(names, job.client)} />
            </dd>
          </div>
          <div className="facts__item">
            <dt className="facts__label">Draft</dt>
            <dd>
              <Hash value={job.draftHash} file label="draft hash" />
            </dd>
          </div>
          <div className="facts__item">
            <dt className="facts__label">Rules</dt>
            <dd>
              <Hash value={job.rulesHash} file label="rules hash" />
            </dd>
          </div>
          {job.winner ? (
            <div className="facts__item">
              <dt className="facts__label">Winner</dt>
              <dd>
                <PartyName party={describeAddress(names, job.winner)} />
                {winnerReport ? <span className="muted num"> {winnerReport.report.features.areaMm2} mm&sup2;</span> : null}
              </dd>
            </div>
          ) : null}
        </dl>
        <PhaseStrip job={job} />
      </header>

      <section className="section" id="quotes" aria-labelledby="quotes-heading">
        <div className="section__head">
          <h2 className="heading" id="quotes-heading">
            Quote check
          </h2>
        </div>
        {receipts.length === 0 ? (
          <Empty title="No quotes">
            {job.state === "Refunded" ? (
              <p>No layout passed, so the bounty went back to the client and there is no board to print.</p>
            ) : (
              <p>
                The client agent asks every listed manufacturer for a quote once the job is finalized, then recomputes each price from the manufacturer&apos;s own
                rate card. Every verdict it signs appears here.
              </p>
            )}
          </Empty>
        ) : (
          <>
            {headline ? <p className="lede">{headline}</p> : null}
            <div className="receipts">
              {receipts.map((rc) => (
                <ReceiptCard key={rc.seq} r={rc} board={board} />
              ))}
            </div>
          </>
        )}
      </section>

      <section className="section" aria-labelledby="timeline-heading">
        <h2 className="heading" id="timeline-heading">
          Timeline
        </h2>
        {steps.length === 0 ? (
          <Empty title="Nothing has happened to this job yet">
            <p>Designers commit to a layout before the commit deadline. Each step shows up here with the proof for it as it happens.</p>
          </Empty>
        ) : (
          <Timeline steps={steps} />
        )}
      </section>
    </>
  );
}
