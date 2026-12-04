import type { Features } from "@fabswarm/core";
import type { QuoteRow } from "../../lib/control/quoteTable.ts";
import { formatHbar } from "../../lib/money.ts";
import { Hbar } from "../Hbar.tsx";
import { PartyName } from "../PartyName.tsx";
import { ReceiptCard, type BoardSource } from "../ReceiptCard.tsx";
import { ActionForm, type ServerAction } from "./ActionForm.tsx";

// The quote comparison. Each row: what the manufacturer asked, what its own published rate card times the measured board
// comes to (recomputed, not repeated), and the verdict. Only a verified row has a Pay button, and paying still re-checks.
export function QuoteTable({
  rows, jobId, csrf, pay, board,
}: {
  rows: QuoteRow[];
  jobId: number;
  csrf: string;
  pay: ServerAction;
  board: (BoardSource & { features: Features }) | null;
}) {
  return (
    <div className="ctl-quotes">
      <div className="ctl-quotes__table" role="table" aria-label="Quotes for this job">
        <div className="ctl-quotes__row ctl-quotes__row--head" role="row">
          <span role="columnheader">Manufacturer</span>
          <span role="columnheader">Quoted</span>
          <span role="columnheader">Its rate card says</span>
          <span role="columnheader">Verdict</span>
          <span role="columnheader">
            <span className="sr-only">Pay</span>
          </span>
        </div>
        {rows.map((r) => (
          <div key={r.seq} role="row" className={`ctl-quotes__row ctl-quotes__row--${r.verdict}`}>
            <span role="cell" className="ctl-quotes__who">
              <PartyName party={r.manufacturer} />
              {r.best ? <span className="badge badge--cheapest">cheapest verified</span> : null}
            </span>
            <span role="cell" data-label="Quoted">
              {r.quoted !== null ? <Hbar tinybars={r.quoted} strike={r.verdict === "refused"} /> : <span className="mono">{r.quotedRaw}</span>}
            </span>
            <span role="cell" data-label="Its rate card says">
              <Hbar tinybars={r.expected} />
            </span>
            <span role="cell" data-label="Verdict" className="ctl-quotes__verdict">
              {r.verdict === "refused" ? (
                <>
                  <strong>REFUSED, no payment</strong>
                  <span className="small">{r.reasons.map((x) => x.code).join(", ")}</span>
                  {r.receipt.overcharge ? <span className="small">{formatHbar(r.receipt.overcharge.delta)} HBAR over its own card</span> : null}
                </>
              ) : r.verdict === "paid" ? (
                <strong>Verified and paid</strong>
              ) : (
                <strong>Verified</strong>
              )}
            </span>
            <span role="cell" className="ctl-quotes__pay">
              {r.payable ? (
                <ActionForm
                  csrf={csrf} action={pay} fields={{ jobId: String(jobId), manufacturer: r.manufacturer.name ?? r.manufacturer.label }}
                  label="Pay this quote" pendingLabel="Paying and printing…" tone="primary"
                />
              ) : null}
            </span>
          </div>
        ))}
      </div>
      <p className="small muted">
        Pay asks the manufacturer again, recomputes the price from the rate card as it is now, checks the kit&apos;s budget, and only then pays. A quote that does not verify is refused by the kit even if you click.
      </p>
      <div className="receipts">
        {rows.map((r) => (
          <ReceiptCard key={r.seq} r={r.receipt} board={board} />
        ))}
      </div>
    </div>
  );
}
