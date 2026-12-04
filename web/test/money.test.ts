import { describe, expect, it } from "vitest";
import { classifyPayment, formatHbar, formatTinybars, parseTinybars } from "../lib/money.ts";
import { buildNameBook } from "../lib/names.ts";
import { CLIENT, D3, MILL, SIM, STRANGER, VERIFIER } from "./fixtures/addresses.ts";
import { NAME_RECORDS } from "./fixtures/registry.ts";

const book = buildNameBook(NAME_RECORDS);

describe("formatHbar: tinybars to HBAR, 5 decimals at most, zeros trimmed", () => {
  it.each([
    [0, "0"],
    [54348000, "0.54348"],
    [67640000, "0.6764"],
    [100000000, "1"],
    [38820000, "0.3882"],
    [10000000, "0.1"],
    [2_000_000_000, "20"],
  ])("%s tinybars is %s HBAR", (tinybars, hbar) => {
    expect(formatHbar(tinybars)).toBe(hbar);
  });

  it("rounds to the nearest 5th decimal instead of cutting", () => {
    expect(formatHbar(12345678)).toBe("0.12346"); // 0.12345678
    expect(formatHbar(12345499)).toBe("0.12345");
    expect(formatHbar(99999999)).toBe("1"); // rounds up across the unit
  });

  it("never shows a non-zero amount as 0", () => {
    expect(formatHbar(1)).toBe("<0.00001");
    expect(formatHbar(499)).toBe("<0.00001");
    expect(formatHbar(500)).toBe("0.00001");
  });

  it("groups thousands so a 1,000 HBAR faucet call is readable", () => {
    expect(formatHbar(100_000_000_000)).toBe("1,000");
    expect(formatHbar(123_456_700_000)).toBe("1,234.567");
  });

  it("takes numbers, bigints and decimal strings (a quote's amount is a string)", () => {
    expect(formatHbar(67640000n)).toBe("0.6764");
    expect(formatHbar("67640000")).toBe("0.6764");
  });

  it("shows a malformed amount as it is, so nothing is hidden", () => {
    expect(formatHbar("not-a-number")).toBe("not-a-number");
    expect(formatHbar(1.5)).toBe("1.5");
    expect(formatHbar(-3)).toBe("-3");
  });

  it("can show more decimals when asked", () => {
    expect(formatHbar(12345678, { maxDecimals: 8 })).toBe("0.12345678");
  });
});

describe("parseTinybars", () => {
  it("accepts non-negative integers in any of the three forms", () => {
    expect(parseTinybars(5)).toBe(5n);
    expect(parseTinybars(5n)).toBe(5n);
    expect(parseTinybars("0")).toBe(0n);
    expect(parseTinybars("54348000")).toBe(54348000n);
  });
  it("rejects everything else", () => {
    for (const bad of [-1, 1.5, NaN, Infinity, "1.5", "-1", "01", "", " 5", "1e3", "abc", null, undefined, {}, -1n]) {
      expect(parseTinybars(bad)).toBeNull();
    }
  });
});

describe("formatTinybars", () => {
  it("shows the exact integer with grouping, for the tooltip that lets anyone recompute", () => {
    expect(formatTinybars(54348000)).toBe("54,348,000");
    expect(formatTinybars(0)).toBe("0");
    expect(formatTinybars("nope")).toBe("nope");
  });
});

describe("classifyPayment: the HLD's marks from the reason and the registry-resolved recipient", () => {
  it("bounty is ① (client to escrow)", () => {
    expect(classifyPayment({ reason: "bounty", from: CLIENT, to: "escrow:job:1" }, book)).toMatchObject({ kind: "bounty", mark: "①" });
  });
  it("award is ④ (escrow to the winner)", () => {
    expect(classifyPayment({ reason: "award", from: "escrow:job:1", to: D3 }, book)).toMatchObject({ kind: "award", mark: "④" });
  });
  it("refund is ↺", () => {
    expect(classifyPayment({ reason: "refund", from: "escrow:job:2", to: CLIENT }, book)).toMatchObject({ kind: "refund", mark: "↺" });
  });
  it("a 402-payment to the verifier is ③ (a designer's verification fee)", () => {
    expect(classifyPayment({ reason: "402-payment", from: D3, to: VERIFIER }, book)).toMatchObject({ kind: "fee", mark: "③" });
  });
  it("a 402-payment to a manufacturer is ② (the print)", () => {
    expect(classifyPayment({ reason: "402-payment", from: CLIENT, to: MILL }, book)).toMatchObject({ kind: "print", mark: "②" });
    expect(classifyPayment({ reason: "402-payment", from: CLIENT, to: SIM }, book)).toMatchObject({ kind: "print", mark: "②" });
  });
  it("matches the recipient whatever the address casing", () => {
    expect(classifyPayment({ reason: "402-payment", from: CLIENT, to: MILL.toUpperCase().replace("0X", "0x") }, book).kind).toBe("print");
  });
  it("a 402-payment to an unlisted address is not guessed at", () => {
    expect(classifyPayment({ reason: "402-payment", from: CLIENT, to: STRANGER }, book)).toMatchObject({ kind: "other", mark: "?" });
  });
  it("faucet funding is its own kind", () => {
    expect(classifyPayment({ reason: "faucet", from: "faucet", to: CLIENT }, book)).toMatchObject({ kind: "funding" });
  });
  it("an unknown reason is shown as the reason it gave", () => {
    const c = classifyPayment({ reason: "tip", from: CLIENT, to: D3 }, book);
    expect(c.kind).toBe("other");
    expect(c.title).toBe("tip");
  });
  it("without a registry, reasons that need no name still classify", () => {
    const empty = buildNameBook([]);
    expect(classifyPayment({ reason: "bounty", from: CLIENT, to: "escrow:job:1" }, empty).mark).toBe("①");
    expect(classifyPayment({ reason: "402-payment", from: CLIENT, to: MILL }, empty).kind).toBe("other");
  });
});
