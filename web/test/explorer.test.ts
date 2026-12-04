import { describe, expect, it } from "vitest";
import { explorerTxUrl, parseExplorerTemplate } from "../lib/explorer.ts";

const HASHSCAN = "https://hashscan.io/testnet/transaction/{tx}";

describe("explorerTxUrl: a link for a transaction reference, only when a template is set", () => {
  it("is null when no template is set (phase 1: nothing to link to)", () => {
    expect(explorerTxUrl(undefined, "L-7")).toBeNull();
    expect(explorerTxUrl("", "L-7")).toBeNull();
    expect(explorerTxUrl("   ", "L-7")).toBeNull();
  });

  it("fills {tx}", () => {
    expect(explorerTxUrl(HASHSCAN, "0.0.1234@1700000000.123456789")).toBe("https://hashscan.io/testnet/transaction/0.0.1234%401700000000.123456789");
    expect(explorerTxUrl(HASHSCAN, "L-7")).toBe("https://hashscan.io/testnet/transaction/L-7");
  });

  it("fills every {tx}, including one in a query string", () => {
    expect(explorerTxUrl("https://x.example/tx?id={tx}&again={tx}", "a b")).toBe("https://x.example/tx?id=a%20b&again=a%20b");
  });

  it("escapes what it is given, so a reference cannot change the URL", () => {
    expect(explorerTxUrl(HASHSCAN, "../../x?y=1#z")).toBe("https://hashscan.io/testnet/transaction/..%2F..%2Fx%3Fy%3D1%23z");
  });

  it("is null for an empty reference", () => {
    expect(explorerTxUrl(HASHSCAN, "")).toBeNull();
  });

  it("ignores a template without {tx}", () => {
    expect(explorerTxUrl("https://hashscan.io/testnet", "L-7")).toBeNull();
  });

  it("ignores a template that is not http(s)", () => {
    expect(explorerTxUrl("javascript:alert({tx})", "L-7")).toBeNull();
    expect(explorerTxUrl("data:text/html,{tx}", "L-7")).toBeNull();
    expect(explorerTxUrl("//evil.example/{tx}", "L-7")).toBeNull();
    expect(explorerTxUrl("not a url {tx}", "L-7")).toBeNull();
  });

  it("allows http for a local explorer", () => {
    expect(explorerTxUrl("http://localhost:8000/tx/{tx}", "L-7")).toBe("http://localhost:8000/tx/L-7");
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
