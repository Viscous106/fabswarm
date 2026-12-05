import { describe, expect, it } from "vitest";
import { explorerTxUrl, isChainTx, parseExplorerTemplate } from "../lib/explorer.ts";

const HASHSCAN = "https://hashscan.io/testnet/transaction/{tx}";
const EVM = `0x${"ab".repeat(32)}`;

describe("explorerTxUrl: a link for a transaction reference, only when a template is set", () => {
  it("is null when no template is set (phase 1: nothing to link to)", () => {
    expect(explorerTxUrl(undefined, "L-7")).toBeNull();
    expect(explorerTxUrl("", "L-7")).toBeNull();
    expect(explorerTxUrl("   ", "L-7")).toBeNull();
  });

  it("fills {tx}", () => {
    expect(explorerTxUrl(HASHSCAN, "0.0.1234@1700000000.123456789")).toBe("https://hashscan.io/testnet/transaction/0.0.1234%401700000000.123456789");
    expect(explorerTxUrl(HASHSCAN, EVM)).toBe(`https://hashscan.io/testnet/transaction/${EVM}`);
  });

  it("never links a local reference (ledger L-7, job event E-3), even with a template set", () => {
    for (const tx of ["L-7", "E-3", "../../x?y=1#z", "0x1234", `0x${"ab".repeat(32)}00`, `${EVM} `]) expect(explorerTxUrl(HASHSCAN, tx)).toBeNull();
  });

  it("knows the chain reference forms", () => {
    expect(isChainTx(EVM)).toBe(true);
    expect(isChainTx(`0x${"cd".repeat(48)}`)).toBe(true); // a Hedera transaction hash
    expect(isChainTx("0.0.1234@1700000000.123456789")).toBe(true);
    expect(isChainTx("0.0.1234-1700000000-123456789")).toBe(true);
    expect(isChainTx("L-7")).toBe(false);
    expect(isChainTx("0.0.1234")).toBe(false); // an account, not a transaction
  });

  it("fills every {tx}, including one in a query string", () => {
    expect(explorerTxUrl("https://x.example/tx?id={tx}&again={tx}", EVM)).toBe(`https://x.example/tx?id=${EVM}&again=${EVM}`);
  });

  it("escapes what it is given, so a reference cannot change the URL", () => {
    expect(explorerTxUrl(HASHSCAN, "0.0.1@1.2")).toBe("https://hashscan.io/testnet/transaction/0.0.1%401.2");
  });

  it("is null for an empty reference", () => {
    expect(explorerTxUrl(HASHSCAN, "")).toBeNull();
  });

  it("ignores a template without {tx}", () => {
    expect(explorerTxUrl("https://hashscan.io/testnet", EVM)).toBeNull();
  });

  it("ignores a template that is not http(s)", () => {
    expect(explorerTxUrl("javascript:alert({tx})", EVM)).toBeNull();
    expect(explorerTxUrl("data:text/html,{tx}", EVM)).toBeNull();
    expect(explorerTxUrl("//evil.example/{tx}", EVM)).toBeNull();
    expect(explorerTxUrl("not a url {tx}", EVM)).toBeNull();
  });

  it("allows http for a local explorer", () => {
    expect(explorerTxUrl("http://localhost:8000/tx/{tx}", EVM)).toBe(`http://localhost:8000/tx/${EVM}`);
  });
});

describe("parseExplorerTemplate: says why a template was ignored", () => {
  it("unset is not an error", () => {
    expect(parseExplorerTemplate(undefined)).toEqual({ template: null, problem: null });
  });
  it("a valid template is kept", () => {
    expect(parseExplorerTemplate(` ${HASHSCAN} `)).toEqual({ template: HASHSCAN, problem: null });
  });
  it("explains each way it can be wrong", () => {
    expect(parseExplorerTemplate("https://hashscan.io/testnet").problem).toMatch(/\{tx\}/);
    expect(parseExplorerTemplate("ftp://x/{tx}").problem).toMatch(/http/);
  });
});

describe("{rawtx}: the EVM hash without 0x (Tachi's explorer)", () => {
  it("strips 0x from an EVM hash; leaves a Hedera id alone", () => {
    const h = `0x${"ab".repeat(32)}`;
    expect(explorerTxUrl("https://signet.tachibtcscan.com/tx/{rawtx}", h)).toBe(`https://signet.tachibtcscan.com/tx/${"ab".repeat(32)}`);
    expect(explorerTxUrl("https://x.io/{rawtx}", "0.0.12@1700000000.1")).toBe("https://x.io/0.0.12%401700000000.1");
    expect(parseExplorerTemplate("https://signet.tachibtcscan.com/tx/{rawtx}").problem).toBeNull();
  });
});

