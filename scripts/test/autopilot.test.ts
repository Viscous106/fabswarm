import { describe, expect, test } from "vitest";
import type { QuoteEntry } from "@pcbx/agent-kit";
import { chooseQuote, demoDraft } from "../src/autopilot.ts";

const entry = (manufacturer: string, amount: string | null, ok: boolean | null): QuoteEntry =>
  ({ manufacturer, amount, req: null, verdict: ok === null ? null : { ok, expected: 0, reasons: ok ? [] : ["AMOUNT"] } }) as QuoteEntry;

describe("chooseQuote", () => {
  test("the cheapest quote among those that VERIFIED, even when an unverified one is cheaper", () => {
    const pick = chooseQuote([entry("sim", "45094000", false), entry("mill", "54420000", true), entry("other", "60000000", true)]);
    expect(pick?.manufacturer).toBe("mill");
  });

  test("nothing verified means nothing to buy", () => {
    expect(chooseQuote([entry("sim", "1", false), entry("down", null, null)])).toBeNull();
    expect(chooseQuote([])).toBeNull();
  });

  test("amounts compare as numbers, not as strings", () => {
    expect(chooseQuote([entry("a", "9000000", true), entry("b", "10000000", true)])?.manufacturer).toBe("a");
  });
});

describe("demoDraft", () => {
  test("is a valid draft pinned to the given library hash", () => {
    const lib = `0x${"ab".repeat(32)}` as const;
    const d = demoDraft(lib);
    expect(d.library).toBe(lib);
    expect(d.parts.length).toBeGreaterThanOrEqual(3);
  });
});
