import { txHref } from "../lib/server.ts";

// A ledger or chain transaction reference. With PCBX_EXPLORER_TX_URL set it links to the explorer; otherwise (phase 1,
// where the ledger is local) it is plain text.
export function TxLink({ tx }: { tx: string }) {
  const href = txHref(tx);
  if (href === null) return <>{tx}</>;
  return (
    <a className="tx-link" href={href} target="_blank" rel="noreferrer noopener">
      {tx}
      <span className="sr-only"> (opens the block explorer)</span>
    </a>
  );
}
