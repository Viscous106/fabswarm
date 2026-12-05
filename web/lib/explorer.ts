// Transaction links. Set PCBX_EXPLORER_TX_URL to a template with {tx}, e.g. https://hashscan.io/testnet/transaction/{tx},
// or {rawtx} for explorers that want an EVM hash without its 0x (Tachi: https://signet.tachibtcscan.com/tx/{rawtx}),
// and every chain transaction reference on /jobs/[id] and /flow becomes a link to it. Local references (the API's
// ledger "L-7" and job events "E-3") belong to no public explorer and are never linked, even with a template set: in
// chain mode the board is on chain while payments may still be local, and a link to a page that cannot exist is worse
// than none.

export interface ExplorerTemplate {
  template: string | null; // null: nothing to link to
  problem: string | null; // why a given template was ignored
}

export function parseExplorerTemplate(raw: string | undefined): ExplorerTemplate {
  const t = raw?.trim() ?? "";
  if (t === "") return { template: null, problem: null };
  if (!t.includes("{tx}") && !t.includes("{rawtx}")) return { template: null, problem: "PCBX_EXPLORER_TX_URL has no {tx} or {rawtx} placeholder, so it was ignored" };
  let url: URL;
  try {
    url = new URL(t.replaceAll("{tx}", "x").replaceAll("{rawtx}", "x"));
  } catch {
    return { template: null, problem: "PCBX_EXPLORER_TX_URL is not a valid http(s) URL once {tx} is filled in, so it was ignored" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { template: null, problem: "PCBX_EXPLORER_TX_URL must be an http or https URL, so it was ignored" };
  return { template: t, problem: null };
}

// What a public explorer can show: an EVM transaction hash (32 bytes), a Hedera transaction hash (48 bytes) or a
// Hedera transaction id (0.0.1234@1700000000.123456789, or the mirror node's 0.0.1234-1700000000-123456789).
export function isChainTx(tx: string): boolean {
  return /^0x(?:[0-9a-fA-F]{64}|[0-9a-fA-F]{96})$/.test(tx) || /^\d+\.\d+\.\d+(?:@\d+\.\d+|-\d+-\d+)$/.test(tx);
}

// The explorer link for one transaction reference, or null. The reference is escaped, so it cannot change the URL.
export function explorerTxUrl(template: string | undefined | null, tx: string): string | null {
  if (!isChainTx(tx)) return null;
  const { template: ok } = parseExplorerTemplate(template ?? undefined);
  return ok === null ? null : ok.replaceAll("{tx}", encodeURIComponent(tx)).replaceAll("{rawtx}", encodeURIComponent(tx.replace(/^0x/i, "")));
}
