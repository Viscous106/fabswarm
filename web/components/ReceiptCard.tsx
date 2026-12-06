import type { Features } from "@fabswarm/core";
import { formatUtc, shortHash } from "../lib/format.ts";
import { formatHbar } from "../lib/money.ts";
import type { Receipt } from "../lib/quotes.ts";
import { Hash } from "./Hash.tsx";
import { Hbar } from "./Hbar.tsx";
import { PartyName } from "./PartyName.tsx";
import { TxLink } from "./TxLink.tsx";

export interface BoardSource {
  features: Features;
  reportHash: string | null;
  verified: boolean;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// One quote, recomputed. Refused: a red-framed receipt, the quoted amount struck through, and a stamp.
// Paid: the same receipt, calm, with the match shown. This is the site's one loud element.
export function ReceiptCard({ r, board }: { r: Receipt; board: BoardSource | null }) {
  const refused = r.verdict === "refused";
  const matches = r.arithmetic !== null && r.quoted !== null && BigInt(r.arithmetic.total) === r.quoted;
  return (
    <article id={`quote-${r.seq}`} className={`receipt receipt--${r.verdict}`} aria-label={`${r.manufacturer.label}, ${r.verdict}`}>
      <header className="receipt__head">
        <div className="receipt__who">
          <h3 className="receipt__name">
            <PartyName party={r.manufacturer} />
          </h3>
          <p className="small muted">
            quoted at {formatUtc(r.at)} UTC {r.cheapest ? <span className="badge badge--cheapest">cheapest on offer</span> : null}
          </p>
        </div>
        {refused ? (
          <p className="stamp stamp--refused">
            <span>REFUSED, no payment</span>
          </p>
        ) : r.verdict === "paid" ? (
          <p className="stamp stamp--paid">
            <span>PAID {"②"}</span>
            {r.escrow ? <span className="stamp__sub">via escrow lock {r.escrow.lockId}, released after delivery</span> : null}
            {r.x402 ? <span className="stamp__sub">via x402, settled before the print</span> : null}
            <span className="stamp__sub">{r.payment ? <TxLink tx={r.payment.txId} short={Boolean(r.escrow)} /> : null}</span>
          </p>
        ) : (
          <p className="stamp stamp--accepted">
            <span>ACCEPTED</span>
            <span className="stamp__sub">{r.escrow ? `paid into escrow (lock ${r.escrow.lockId}, ${r.escrow.state})` : "not paid yet"}</span>
          </p>
        )}
      </header>

      {r.arithmetic ? (
        <div className="receipt__lines">
          <p className="small muted">
            Its own rate card (registry block {r.arithmetic.block}) applied to the winning board
            {board
              ? ` (${board.features.areaMm2} mm², ${plural(board.features.holes, "hole", "holes")}, ${plural(board.features.layers, "layer", "layers")})`
              : ""}
            :
          </p>
          {r.arithmetic.lines.map((l) => (
            <div className="receipt__line" key={l.key}>
              <div>
                <span>{l.label}</span>
                {l.calc ? <span className="receipt__calc">{l.calc}</span> : null}
              </div>
              <Hbar tinybars={l.tinybars} unit={false} />
            </div>
          ))}
          <div className="receipt__line receipt__sum">
            <div>
              <strong>rate card × board</strong>
              <span className="receipt__calc">what it should have charged</span>
            </div>
            <Hbar tinybars={r.arithmetic.total} />
          </div>
        </div>
      ) : (
        <p className="receipt__note">
          The client agent logged <Hbar tinybars={r.expected} /> as the expected amount. Not recomputed here: {r.note}.
        </p>
      )}

      <div className="receipt__quoted">
        <span>It quoted</span>
        {r.quoted !== null ? <Hbar tinybars={r.quoted} strike={refused} /> : <span className="mono">{r.quotedRaw}</span>}
        {r.overcharge ? (
          <p className="receipt__over">
            {formatHbar(r.overcharge.delta)} HBAR over its own card (×{Number(r.overcharge.ratio.toFixed(2))})
          </p>
        ) : null}
        {!refused && matches ? <p className="verdict--paid">Equals rate card × board.</p> : null}
      </div>

      {r.reasons.length > 0 ? (
        <ul className="receipt__reasons" aria-label="Reasons given">
          {r.reasons.map((x) => (
            <li key={x.code}>
              <span className="mono">{x.code}</span> {x.text}
            </li>
          ))}
        </ul>
      ) : null}

      {r.issues.length > 0 ? (
        <div className="receipt__issues">
          <p className="receipt__issues-title">Order check</p>
          <ul aria-label="Order check">
            {r.issues.map((x) => (
              <li key={`${x.code}-${x.message}`} className={x.severity === "reject" ? "receipt__issue receipt__issue--reject" : "receipt__issue"}>
                <span className="receipt__issue-kind">{x.severity === "reject" ? "cannot make" : x.code === "NO_OFFER" ? "price" : "extra"}</span> {x.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <footer className="receipt__sig">
        {board?.reportHash ? (
          <p>
            Board report <Hash value={board.reportHash} file label="report hash" />{" "}
            {board.verified ? (
              <span className="verdict--paid">hash recomputed here, it matches</span>
            ) : (
              <span className="verdict--refused">hash does not match the bytes served</span>
            )}
          </p>
        ) : null}
        <p>
          Verdict signed by <span className="mono" title={r.signer}>{shortHash(r.signer, 8, 6)}</span> <Hash value={r.signature} label="signature" />
        </p>
      </footer>
    </article>
  );
}
