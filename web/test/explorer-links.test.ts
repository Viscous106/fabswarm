import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The pages read PCBX_EXPLORER_TX_URL once, when lib/server.ts loads; each case loads it fresh.
async function render(env: string | undefined, tx: string): Promise<string> {
  vi.resetModules();
  if (env === undefined) vi.stubEnv("PCBX_EXPLORER_TX_URL", "");
  else vi.stubEnv("PCBX_EXPLORER_TX_URL", env);
  const { TxLink } = await import("../components/TxLink.tsx");
  return renderToStaticMarkup(createElement(TxLink, { tx }));
}

afterEach(() => vi.unstubAllEnvs());

describe("TxLink: transaction references become links only when an explorer is configured", () => {
  it("is plain text when PCBX_EXPLORER_TX_URL is unset (phase 1)", async () => {
    expect(await render(undefined, "L-7")).toBe("L-7");
  });
  it("is a link to the explorer when it is set", async () => {
    const tx = `0x${"ab".repeat(32)}`;
    const html = await render("https://hashscan.io/testnet/transaction/{tx}", tx);
    expect(html).toContain(`href="https://hashscan.io/testnet/transaction/${tx}"`);
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).toContain(`>${tx}`);
  });
  it("stays plain text for a local reference even when it is set (the ledger is not on chain)", async () => {
    expect(await render("https://hashscan.io/testnet/transaction/{tx}", "L-7")).toBe("L-7");
  });
  it("ignores a bad template", async () => {
    expect(await render("javascript:alert({tx})", "L-7")).toBe("L-7");
  });
});
