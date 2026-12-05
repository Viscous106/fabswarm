import type { NameBook } from "../lib/names.ts";
import { describeAddress } from "../lib/names.ts";
import { lockSentence, lockSteps, ratingSentence, type JobTrust } from "../lib/trust.ts";
import { Hbar } from "./Hbar.tsx";
import { PartyName } from "./PartyName.tsx";
import { TxLink } from "./TxLink.tsx";

// On-chain trust for one job: each quoted manufacturer's rating from the Ratings contract (only clients of finalized jobs
// can rate, once per job) and every PrintEscrow lock for the job. Read on the server from the contracts themselves.
export function TrustPanel({ trust, note, names, now }: { trust: JobTrust | null; note: string | null; names: NameBook; now: number }) {
  if (!trust) {
    return note ? <p className="panel-help">The contracts could not be read: {note}</p> : null;
  }
  return (
    <>
      <p className="panel-help">
        Read from the chain on every page load, not from our API.
        {trust.ratingsAddress ? <> Ratings contract <code title={trust.ratingsAddress}>{trust.ratingsAddress}</code>.</> : null}
        {trust.escrowAddress ? <> Escrow contract <code title={trust.escrowAddress}>{trust.escrowAddress}</code>.</> : null}
      </p>
      {trust.ratingsAddress ? (
        <>
          <h3 className="trust__h">Manufacturer ratings (current record)</h3>
          <p className="small muted">Each manufacturer's rating as it stands now, from every finalized job its clients rated; a past job's client may have seen fewer ratings.</p>
          {trust.ratings.length === 0 ? (
            <p className="muted">No manufacturer has quoted this job yet.</p>
          ) : (
            <ul className="trust__list">
              {trust.ratings.map((r) => (
                <li key={r.address}>
                  <PartyName party={describeAddress(names, r.address)} /> <span className="num">{ratingSentence(r)}</span>
                  <span className="muted num"> (competes at {(r.priceFactor * 100).toFixed(1)}% of its price)</span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
      {trust.escrowAddress ? (
        <>
          <h3 className="trust__h">Print escrow</h3>
          {trust.locks.length === 0 ? (
            <p className="muted">
              No lock for this job{trust.totalLocks > trust.scanned ? ` among the newest ${trust.scanned} of ${trust.totalLocks} locks` : ""}. The print is paid into a lock once
              the client accepts a quote.
            </p>
          ) : (
            <ul className="trust__list">
              {trust.locks.map((l) => (
                <li key={l.lockId}>
                  <strong>Lock {l.lockId}</strong>: <Hbar tinybars={l.amount} /> for <PartyName party={describeAddress(names, l.payee)} />
                  <br />
                  <span className={`trust__state trust__state--${l.state.toLowerCase()}`}>{lockSentence(l, now)}</span>
                  {lockSteps(l).length > 0 ? (
                    <ol className="trust__steps">
                      {lockSteps(l).map(([what, tx]) => (
                        <li key={what}>
                          <span className="small muted">{what}: </span>
                          <TxLink tx={tx} short />
                        </li>
                      ))}
                    </ol>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </>
  );
}
