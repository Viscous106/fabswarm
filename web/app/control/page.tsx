import type { Metadata } from "next";
import { Fragment } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { modeText } from "../../lib/mode.ts";
import { formatHbar } from "../../lib/money.ts";
import { ApiDown } from "../../components/Empty.tsx";
import { Icon } from "../../components/Icons.tsx";
import { LinkPending } from "../../components/control/LinkPending.tsx";
import { StateChip } from "../../components/StateChip.tsx";
import { ActionLog } from "../../components/control/ActionLog.tsx";
import { AutopilotPanel } from "../../components/control/AutopilotPanel.tsx";
import { DisabledNotice } from "../../components/control/DisabledNotice.tsx";
import { JobPanel } from "../../components/control/JobPanel.tsx";
import { PostJobForm } from "../../components/control/PostJobForm.tsx";
import { ORDER_CHOICES } from "../../lib/control/orderChoices.ts";
import { ServiceStrip } from "../../components/control/ServiceStrip.tsx";
import { PRESETS } from "../../lib/control/presets.ts";
import { controlLoaders, controlService } from "../../lib/control/runtime.ts";
import type { ServiceStatus } from "../../lib/control/health.ts";
import { publicMode } from "../../lib/control/guard.ts";
import { config, guard, loaders } from "../../lib/server.ts";
import { autopilotStartAction, autopilotStopAction, finalizeAction, payAction, postJobAction, quotesAction, rateAction, refundAction, releaseAction, unlockAction } from "./actions.ts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Control" };

type Props = { searchParams: Promise<{ job?: string | string[] }> };

const apiDownStatus = (): ServiceStatus[] => [
  { id: "api", label: "API", url: config.apiUrl, simulated: false, note: null, up: false, detail: "not reachable", ms: null },
];

export default async function ControlPage({ searchParams }: Props) {
  const service = controlService();
  const isPublic = publicMode(process.env); // the access-code site: no autopilot, no quotes, paying or printing
  const denied = service.authorizeRead(await headers());
  if (denied) {
    return (
      <div className="page wrap">
        <header className="page__head">
          <p className="eyebrow">Control panel</p>
          <h1 className="title">Drive the market</h1>
        </header>
        <DisabledNotice reason={denied.code} message={denied.message} unlockAction={unlockAction} />
      </div>
    );
  }

  const csrf = service.csrfToken();
  const jobParam = (await searchParams).job;
  const jobText = Array.isArray(jobParam) ? jobParam[0] : jobParam;
  const jobId = jobText !== undefined && /^[1-9][0-9]{0,15}$/.test(jobText) ? Number(jobText) : null;

  const snap = await service.snapshot();
  const nowMs = Date.now();
  const overview = await guard(() => controlLoaders.loadOverview({ nowSec: Math.floor(nowMs / 1000), clientAddress: snap.error === null ? snap.clientAddress : null }));
  const jobPage = jobId === null ? null : await guard(() => loaders.loadJob(jobId));
  const run = service.autopilot();
  const busy = run?.status === "running";

  const mode = modeText(overview.down ? "unknown" : overview.value.chain, process.env.PCBX_CHAIN_UNITS, config.ensRoot);
  const watching = jobId !== null || run !== null;
  return (
    <div className="page wrap">
      <header className="page__head">
        <p className="eyebrow enter" style={{ ["--i" as string]: 0 }}>
          Control panel
        </p>
        <h1 className="title enter" style={{ ["--i" as string]: 1 }}>
          Drive the market
        </h1>
        <p className="lede enter" style={{ ["--i" as string]: 2 }}>
          {isPublic
            ? "Post a job to the live market, watch the designers compete for it, and finalize it. Every step uses the agent kit's client functions, on the server, under its spending budget."
            : "Drive the whole market from here: post a job, watch the designers, finalize, compare quotes against each manufacturer's own rate card, pay one that verifies, and see the print finish. Every step uses the agent kit's client functions, on the server, under its spending budget."}
        </p>
        <div className="demo-note enter" style={{ ["--i" as string]: 3 }}>
          <Icon name="info" />
          <p>
            {isPublic
              ? "Public site, behind an access code. Each step is a real transaction on Hedera testnet, signed with the team's demo wallet (its key stays on the server and never reaches your browser) and waits for a block. Jobs are taken by the agents on the team's own machine, so one posted while they are off waits for its deadline. Quotes, paying and printing are not offered here."
              : mode.control}{" "}
            <Link href="/stack">How the pieces fit</Link>
          </p>
        </div>
      </header>

      {overview.down ? (
        <>
          <ApiDown apiUrl={config.apiUrl} problem={overview.problem} />
          <ServiceStrip services={apiDownStatus()} designers={[]} />
        </>
      ) : (
        <ServiceStrip services={overview.value.services} designers={overview.value.designers} />
      )}

      {snap.error !== null ? (
        <div className="empty empty--down" role="alert">
          <h2 className="subheading">The client key or the chain settings are not available</h2>
          <p>{snap.error}</p>
        </div>
      ) : (
        <>
          {snap.fault ? (
            <div className="empty empty--down" role="alert">
              <h2 className="subheading">The kit cannot spend right now</h2>
              <p>{snap.fault}</p>
            </div>
          ) : null}
          {(() => {
            const form = (
              <Fragment key="form">
          <section className="section ctl-new" aria-label="Post a job">
        <PostJobForm
          csrf={csrf} presets={PRESETS} policy={snap.policy} action={postJobAction} autopilotAction={isPublic ? undefined : autopilotStartAction} choices={ORDER_CHOICES}
          title="Post a job" busy={busy}
        />
        <aside className="summary" aria-labelledby="budget-h">
        <h2 id="budget-h">Budget</h2>
        <dl className="ctl-budget">
          <div className="facts__item">
            <dt className="facts__label">Client</dt>
            <dd className="mono" title={snap.clientAddress}>
              {snap.clientAddress.slice(0, 10)}…{snap.clientAddress.slice(-4)}
            </dd>
          </div>
          <div className="facts__item">
            <dt className="facts__label">{mode.chainId === null ? "Ledger balance" : "Balance"}</dt>
            <dd>
              {overview.down || overview.value.clientBalance === null ? (
                mode.chainId !== null ? (
                  <span title={overview.down ? undefined : (overview.value.clientBalanceNote ?? undefined)}>on chain {mode.chainId}</span>
                ) : (
                  "unknown"
                )
              ) : (
                <>
                  {formatHbar(overview.value.clientBalance)} HBAR{mode.chainId !== null ? <span className="muted small"> on chain {mode.chainId}</span> : null}
                </>
              )}
            </dd>
          </div>
          <div className="facts__item">
            <dt className="facts__label">Spent today</dt>
            <dd>
              {formatHbar(snap.spentToday)} of {formatHbar(snap.policy.maxPerDay)} HBAR
            </dd>
          </div>
          <div className="facts__item">
            <dt className="facts__label">Limits</dt>
            <dd className="small">
              bounty {formatHbar(snap.policy.maxBounty)}, one print {formatHbar(Math.min(snap.policy.maxPerBoard, snap.policy.askHumanAbove))} HBAR
            </dd>
          </div>
          {snap.unresolved.length > 0 ? (
            <div className="facts__item">
              <dt className="facts__label">Needs a human</dt>
              <dd className="small">{snap.unresolved.join(", ")}</dd>
            </div>
          ) : null}
        </dl>
        <p className="small muted ctl-budget__note">The kit&apos;s own limits. Every payment is checked against them on the server, whatever is clicked here.</p>
        </aside>
      </section>
              </Fragment>
            );
            const watch = (
              <Fragment key="watch">
          {isPublic ? null : <AutopilotPanel run={run} csrf={csrf} stop={autopilotStopAction} />}

      {!overview.down && overview.value.recentJobs.length > 0 ? (
        <nav className="ctl-jobs" aria-label="Recent jobs">
          <span className="muted small">Jobs</span>
          {overview.value.recentJobs.map((j) => (
            <Link key={j.jobId} className="ctl-jobchip" href={`/control?job=${j.jobId}`} aria-current={j.jobId === jobId ? "true" : undefined}>
              Job {j.jobId} <StateChip state={j.state} />
              <LinkPending />
            </Link>
          ))}
        </nav>
      ) : null}

      {jobId !== null && !jobPage?.down && jobPage?.value === null ? (
        <div className="empty">
          <h2 className="subheading">There is no job {jobId}</h2>
          <p>Post one above, or pick one of the recent jobs.</p>
        </div>
      ) : null}
      {jobPage && !jobPage.down && jobPage.value ? (
        <JobPanel page={jobPage.value} nowMs={nowMs} csrf={csrf} actions={{ finalize: finalizeAction, refund: refundAction, quotes: quotesAction, pay: payAction, release: releaseAction, rate: rateAction }} publicSite={isPublic} />
      ) : null}
              </Fragment>
            );
            return watching ? (
              <>
                {watch}
                {form}
              </>
            ) : (
              <>
                {form}
                {watch}
              </>
            );
          })()}
        </>
      )}

      <ActionLog entries={service.log()} />
    </div>
  );
}
