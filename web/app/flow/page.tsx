import type { Metadata } from "next";
import Link from "next/link";
import { ApiDown, Empty } from "../../components/Empty.tsx";
import { Hbar } from "../../components/Hbar.tsx";
import { Icon } from "../../components/Icons.tsx";
import { PartyName } from "../../components/PartyName.tsx";
import { TxLink } from "../../components/TxLink.tsx";
import { formatUtc } from "../../lib/format.ts";
import type { FlowRow } from "../../lib/flow.ts";
import { config, guard, loaders } from "../../lib/server.ts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Money flow" };

// HLD section 7: who pays whom, and what triggers it.
const LEGEND_CHAIN = [
  { mark: "⏸", text: "The contract could not pay a recipient at once (it refused the transfer), so it keeps the amount owed. Nothing left the contract." },
  { mark: "⇩", text: "The recipient later withdraws what the contract owes it. A withdrawal belongs to no job." },
];

const LEGEND = [
  { mark: "①", text: "Client agent to escrow: the bounty, when the job is posted." },
  { mark: "③", text: "Designer to verifier: a fee for each official check." },
  { mark: "④", text: "Escrow to the winning designer: the bounty, once scoring closes." },
  { mark: "②", text: "Client agent to manufacturer: the print, only after its quote was recomputed and matched." },
  { mark: "✗", text: "A refused quote: the client agent signs a log and nothing moves." },
  { mark: "↺", text: "Escrow to client: the bounty comes back when no layout passed." },
];

function Row({ row }: { row: FlowRow }) {
  if (row.kind === "refusal" && row.refusal && row.to) {
    const quoted = /^(0|[1-9][0-9]*)$/.test(row.refusal.quoted) ? row.refusal.quoted : null;
    return (
      <li id={`refusal-${row.seq}`} className="ledger__row ledger__row--refusal">
        <span className="mark mark--refusal" title="refused">
          {row.mark}
        </span>
        <div className="ledger__refusal-body">
          <p className="ledger__refusal-title">{row.title}</p>
          <p>
            <PartyName party={row.to} /> quoted {quoted !== null ? <Hbar tinybars={quoted} strike /> : <span className="mono">{row.refusal.quoted}</span>}. Its own rate
            card times the board is <Hbar tinybars={row.refusal.expected} />
            {row.refusal.reasons.length > 0 ? <span className="muted"> ({row.refusal.reasons.join(", ")})</span> : null}.
          </p>
          <p className="small">
            <Link href={`/jobs/${row.jobId}#quotes`}>See the arithmetic</Link> <span className="muted num">signed {formatUtc(row.at)} UTC</span>
          </p>
        </div>
        <div className="ledger__amount small verdict--refused">nothing moved</div>
      </li>
    );
  }
  return (
    <li id={row.txId ?? undefined} className={row.mark === "+" ? "ledger__row ledger__row--funding" : "ledger__row"}>
      <span className="mark" title={row.title}>
        {row.mark}
      </span>
      <div className="ledger__route">
        <PartyName party={row.from} />
        <span className="ledger__arrow" aria-label="to">
          →
        </span>
        {row.to ? <PartyName party={row.to} /> : null}
      </div>
      <div className="ledger__title">
        <span>{row.title}</span> <span className="small muted">{row.reason}</span>
      </div>
      <div className="ledger__amount">{row.amount !== null ? <Hbar tinybars={row.amount} /> : null}</div>
      <div className="ledger__tx mono">{row.txId ? <TxLink tx={row.txId} short /> : null}</div>
    </li>
  );
}

export default async function FlowPage() {
  const r = await guard(() => loaders.loadFlow());
  const chain = r.down ? null : r.value.chain;

  return (
    <div className="page wrap">
      <header className="page__head">
        <p className="eyebrow enter" style={{ ["--i" as string]: 0 }}>
          Money flow
        </p>
        <h1 className="title enter" style={{ ["--i" as string]: 1 }}>
          Who paid whom, and why
        </h1>
        <p className="lede enter" style={{ ["--i" as string]: 2 }}>
          Every payment on the ledger, and every quote the client agent refused. Amounts are HBAR; hover one for the exact tinybars. Names come from the registry;
          an address it does not list is shown as it is, marked unlisted.
        </p>
        <div className="demo-note enter" style={{ ["--i" as string]: 3 }}>
          <Icon name="info" />
          {chain ? (
            <p>
              {process.env.PCBX_PAYMENTS === "x402" ? (
                <>
                  <strong>Chain mode with x402.</strong> The bounty and the winner&apos;s payout are the JobBoard contract on chain {chain.chainId}. The verifier fee and the print are x402 payments: the buyer signs a Hedera transfer, the seller delivers (the print after settlement), and the facilitator submits it. The rows below come from contract events, so those two payments are not listed here yet; each has its own Hedera transaction on HashScan.
                </>
              ) : (
                <>
                  <strong>Chain mode.</strong> These are native transfers on chain {chain.chainId}; the escrow is the JobBoard contract. This is not x402: the buyer still pays first.
                </>
              )}
            </p>
          ) : (
            <p>
              <strong>Phase 1 ledger.</strong> These are local ledger transactions, not chain transactions. Phase 2 moves the same payments to x402 on Hedera.
            </p>
          )}
        </div>
        <ul className="legend" aria-label="What each mark means">
          {(chain ? [...LEGEND, ...LEGEND_CHAIN] : LEGEND).map((l, i) => (
            <li className="legend__item reveal" style={{ ["--i" as string]: i }} key={l.mark}>
              <span className={l.mark === "✗" ? "mark mark--refusal" : "mark"}>{l.mark}</span>
              <p>{l.text}</p>
            </li>
          ))}
        </ul>
      </header>

      {r.down ? (
        <ApiDown apiUrl={config.apiUrl} problem={r.problem} />
      ) : r.value.groups.length === 0 ? (
        <Empty title="No payments yet">
          <p>Nothing has moved on the ledger. Fund a client with the dev faucet and post a job, or run the demo data script:</p>
          <pre className="mono">node web/scripts/demo-data.ts</pre>
        </Empty>
      ) : (
        <>
          {r.value.groups.map((g) => (
            <section className="section" key={g.jobId} aria-labelledby={`group-${g.jobId}`}>
              <div className="section__head">
                <h2 className="heading" id={`group-${g.jobId}`}>
                  {g.jobId === 0 ? (g.rows.every((x) => x.mark === "+") ? "Funding" : "Not tied to a job") : <Link href={`/jobs/${g.jobId}`}>Job {g.jobId}</Link>}
                </h2>
                {g.paidOut > 0 ? (
                  <p className="muted">
                    Paid for services: <Hbar tinybars={g.paidOut} />
                  </p>
                ) : null}
              </div>
              <ol className="ledger">
                {g.rows.map((row) => (
                  <Row key={row.seq} row={row} />
                ))}
              </ol>
            </section>
          ))}

          {chain ? (
            <section className="section" aria-labelledby="balances-heading">
              <h2 className="heading" id="balances-heading">
                Where the money is now
              </h2>
              {r.value.chainBalances ? (
                <>
                  <p className="prose muted">
                    Read from the chain just now (chain {chain.chainId}, block {r.value.chainBalances.block}), not from a ledger this site keeps. The escrow is the JobBoard contract{" "}
                    <span className="mono" style={{ overflowWrap: "anywhere" }}>{chain.contract}</span>.
                  </p>
                  <ul className="balances">
                    {r.value.chainBalances.rows.map((b) => (
                      <li className="balances__row" key={b.party.address ?? b.party.label}>
                        <PartyName party={b.party} />
                        <span title={b.exact ? undefined : "rounded down: this account also holds less than one tinybar (gas costs on a local chain)"}>
                          <Hbar tinybars={b.balance} />
                          {b.exact ? null : <span className="small muted"> (rounded)</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <div className="demo-note">
                  <Icon name="info" />
                  <p>
                    Balances are on the chain (chain {chain.chainId}, escrow contract <span className="mono" style={{ overflowWrap: "anywhere" }}>{chain.contract}</span>), not on a ledger this site keeps.{" "}
                    {r.value.chainBalancesNote ? `They could not be read just now: ${r.value.chainBalancesNote}. ` : ""}Follow the transaction references above to see what each one moved.
                  </p>
                </div>
              )}
            </section>
          ) : r.value.balances.length > 0 ? (
            <section className="section" aria-labelledby="balances-heading">
              <h2 className="heading" id="balances-heading">
                Where the money is now
              </h2>
              <ul className="balances">
                {r.value.balances.map((b) => (
                  <li className="balances__row" key={b.party.address ?? b.party.label}>
                    <PartyName party={b.party} />
                    <Hbar tinybars={b.balance} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
