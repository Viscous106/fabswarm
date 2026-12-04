import Link from "next/link";
import { ApiDown, Empty } from "../components/Empty.tsx";
import { Hbar } from "../components/Hbar.tsx";
import { PartyName } from "../components/PartyName.tsx";
import { StateChip } from "../components/StateChip.tsx";
import { formatUtc, formatUtcShort } from "../lib/format.ts";
import { config, guard, loaders } from "../lib/server.ts";

export const dynamic = "force-dynamic";

export default async function JobBoardPage() {
  const r = await guard(() => loaders.loadBoard());
  if (r.down) return <ApiDown apiUrl={config.apiUrl} />;
  const { rows, latestRefusal } = r.value;

  return (
    <>
      <header className="page__head">
        <h1 className="title">Every number on this board can be recomputed.</h1>
        <p className="lede">
          Designer agents compete to lay out a PCB, and the smallest board that passes the design-rule check wins the bounty. Manufacturers quote from a
          rate card they publish, and the client agent recomputes each quote before it pays.
        </p>
        {latestRefusal ? (
          <p className="latest">
            <span>
              <strong>Latest refusal, job {latestRefusal.jobId}.</strong> <PartyName party={latestRefusal.manufacturer} /> quoted{" "}
              <Hbar tinybars={latestRefusal.quoted} strike />, but its own rate card times the board says <Hbar tinybars={latestRefusal.expected} />. No payment was made.
            </span>
            <Link href={`/jobs/${latestRefusal.jobId}#quotes`}>See the receipts</Link>
          </p>
        ) : null}
      </header>

      <section className="section" aria-labelledby="jobs-heading">
        <h2 className="heading" id="jobs-heading">
          Jobs
        </h2>
        {rows.length === 0 ? (
          <Empty title="No jobs yet">
            <p>Post one from an agent with the kit installed (see the Agent kit page), or fill this board with a whole demo cycle:</p>
            <pre className="mono">node web/scripts/demo-data.ts</pre>
          </Empty>
        ) : (
          <table className="board">
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Bounty</th>
                <th scope="col">Deadlines (UTC)</th>
                <th scope="col">Designers</th>
                <th scope="col">Winner</th>
                <th scope="col">Quotes</th>
                <th scope="col">Last activity</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const j = row.job;
                return (
                  <tr key={j.jobId}>
                    <td className="board__wide">
                      <div className="board__stack">
                        <Link className="board__id" href={`/jobs/${j.jobId}`} aria-label={`Job ${j.jobId}`}>
                          {j.jobId}
                        </Link>
                        <StateChip state={j.state} />
                      </div>
                    </td>
                    <td data-label="Bounty">
                      <Hbar tinybars={j.bounty} />
                    </td>
                    <td data-label="Deadlines (UTC)">
                      <div className="board__stack small num">
                        <span title={`${formatUtc(j.commitDl, true)} UTC`}>commit {formatUtcShort(j.commitDl)}</span>
                        <span title={`${formatUtc(j.revealDl, true)} UTC`}>reveal {formatUtcShort(j.revealDl)}</span>
                        <span title={`${formatUtc(j.scoreDl, true)} UTC`}>score {formatUtcShort(j.scoreDl)}</span>
                      </div>
                    </td>
                    <td data-label="Designers">
                      <div className="board__stack">
                        <span>
                          <strong>{row.designers.committed}</strong> committed
                        </span>
                        <span className="small muted">
                          {row.designers.revealed} revealed, {row.designers.scored} scored, {row.designers.passed} passed
                        </span>
                      </div>
                    </td>
                    <td data-label="Winner">
                      {row.winner ? (
                        <div className="board__stack">
                          <PartyName party={row.winner} />
                          {row.winnerArea !== null ? <span className="small muted num">{row.winnerArea} mm&sup2;</span> : null}
                        </div>
                      ) : (
                        <span className="muted">{j.state === "Refunded" ? "none, bounty refunded" : "not decided"}</span>
                      )}
                    </td>
                    <td data-label="Quotes">
                      {row.quotes.refused + row.quotes.accepted === 0 ? (
                        <span className="muted">none yet</span>
                      ) : (
                        <div className="board__stack">
                          <div className="board__tags">
                            {row.quotes.refused > 0 ? <span className="refused-count">{row.quotes.refused} refused</span> : null}
                            {row.quotes.accepted > 0 ? <span>{row.quotes.accepted} accepted</span> : null}
                          </div>
                          {row.printPaid ? (
                            <span className="small">
                              paid <PartyName party={row.printPaid.to} /> <Hbar tinybars={row.printPaid.amount} />
                            </span>
                          ) : null}
                        </div>
                      )}
                    </td>
                    <td data-label="Last activity" className="num small">
                      {row.lastAt === null ? <span className="muted">none</span> : <span title={`${formatUtc(row.lastAt, true)} UTC`}>{formatUtcShort(row.lastAt)}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
