// Transaction links. Phase 1's ledger ids ("L-7") belong to no public explorer, so by default nothing is linked.
// Set PCBX_EXPLORER_TX_URL to a template with {tx}, e.g. https://hashscan.io/testnet/transaction/{tx}, and every
// ledger or chain transaction reference on /jobs/[id] and /flow becomes a link to it.

export interface ExplorerTemplate {
  template: string | null; // null: nothing to link to
  problem: string | null; // why a given template was ignored
}

export function parseExplorerTemplate(raw: string | undefined): ExplorerTemplate {
  const t = raw?.trim() ?? "";
  if (t === "") return { template: null, problem: null };
  if (!t.includes("{tx}")) return { template: null, problem: "PCBX_EXPLORER_TX_URL has no {tx} placeholder, so it was ignored" };
  let url: URL;
  try {
    url = new URL(t.replaceAll("{tx}", "x"));
  } catch {
    return { template: null, problem: "PCBX_EXPLORER_TX_URL is not a valid http(s) URL once {tx} is filled in, so it was ignored" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { template: null, problem: "PCBX_EXPLORER_TX_URL must be an http or https URL, so it was ignored" };
  return { template: t, problem: null };
}

// The explorer link for one transaction reference, or null. The reference is escaped, so it cannot change the URL.
export function explorerTxUrl(template: string | undefined | null, tx: string): string | null {
  if (tx === "") return null;
  const { template: ok } = parseExplorerTemplate(template ?? undefined);
  return ok === null ? null : ok.replaceAll("{tx}", encodeURIComponent(tx));
}
