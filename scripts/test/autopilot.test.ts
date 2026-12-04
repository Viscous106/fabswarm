import { describe, expect, test } from "vitest";
import type { QuoteEntry } from "@fabswarm/agent-kit";
import { RemoteError } from "@fabswarm/core";
import { chooseQuote, demoDraft, finalizeWithRetry } from "../src/autopilot.ts";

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

describe("finalizeWithRetry", () => {
  const ARGS = { jobId: 7, caller: "0x00000000000000000000000000000000000000c1" as const };
  // a board whose finalize fails with the given codes in turn, then answers
  const board = (codes: string[]) => {
    let calls = 0;
    return {
      get calls() {
        return calls;
      },
      finalize: async () => {
        const code = codes[calls++];
        if (code) throw new RemoteError(code, 409);
        return { winner: "0x00000000000000000000000000000000000000d1" as const, txRef: "0xabc" };
      },
    };
  };
  const fast = () => {
    const waits: number[] = [];
    const lines: string[] = [];
    return { waits, lines, o: { delayMs: 2500, sleep: async (ms: number) => void waits.push(ms), log: (l: string) => void lines.push(l) } };
  };

  test("TOO_EARLY (the host clock is ahead of the chain's) is retried, spaced, until it goes through", async () => {
    const b = board(["TOO_EARLY", "TOO_EARLY"]);
    const f = fast();
    const r = await finalizeWithRetry(b as never, ARGS, f.o);
    expect(r.winner).toBe("0x00000000000000000000000000000000000000d1");
    expect(b.calls).toBe(3);
    expect(f.waits).toEqual([2500, 2500]);
    expect(f.lines.join("\n")).toMatch(/TOO_EARLY/);
  });

  test("no retry when it works the first time", async () => {
    const b = board([]);
    const f = fast();
    await finalizeWithRetry(b as never, ARGS, f.o);
    expect(b.calls).toBe(1);
    expect(f.waits).toEqual([]);
  });

  test("any other error is thrown at once: only TOO_EARLY is a clock question", async () => {
    for (const code of ["NO_PASS", "SETTLED", "RPC_ERROR"]) {
      const b = board([code]);
      await expect(finalizeWithRetry(b as never, ARGS, fast().o)).rejects.toMatchObject({ code });
      expect(b.calls).toBe(1);
    }
  });

  test("TOO_EARLY forever gives up after the retries with the last error", async () => {
    const b = board(Array(50).fill("TOO_EARLY"));
    const f = fast();
    await expect(finalizeWithRetry(b as never, ARGS, { ...f.o, retries: 4 })).rejects.toMatchObject({ code: "TOO_EARLY" });
    expect(b.calls).toBe(5); // the first try and four retries
    expect(f.waits.length).toBe(4);
  });

  test("a non-TOO_EARLY error after some TOO_EARLY ones is still thrown at once", async () => {
    const b = board(["TOO_EARLY", "SETTLED"]);
    await expect(finalizeWithRetry(b as never, ARGS, fast().o)).rejects.toMatchObject({ code: "SETTLED" });
    expect(b.calls).toBe(2);
  });
});
