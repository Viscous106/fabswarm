import { shortTx } from "../lib/format.ts";
import { txHref } from "../lib/server.ts";

// A ledger or chain transaction reference. With PCBX_EXPLORER_TX_URL set it links to the explorer; otherwise (phase 1,
// where the ledger is local, or a local chain) it is plain text. `short` shortens a 66-character chain hash for a table
// cell; the full hash stays in the title.
export function TxLink({ tx, short = false }: { tx: string; short?: boolean }) {
  const href = txHref(tx);
  const label = short ? shortTx(tx) : tx;
  if (href === null) return label === tx ? <>{tx}</> : <span title={tx}>{label}</span>;
  return (
    <a className="tx-link" href={href} target="_blank" rel="noreferrer noopener" title={label === tx ? undefined : tx}>
      {label}
      <span className="sr-only"> (opens the block explorer)</span>
    </a>
  );
}
