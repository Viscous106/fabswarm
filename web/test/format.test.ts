import { describe, expect, it } from "vitest";
import { formatLength, formatUtc, formatUtcShort, shortHash } from "../lib/format.ts";
import { T0 } from "./fixtures/jobs.ts";

describe("shortHash", () => {
  it("keeps the start and the end of a long hash", () => {
    expect(shortHash("0x20fa9e1c4d5b6a7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5be6f")).toBe("0x20fa9e1c…d5be6f");
  });
  it("leaves a short value alone", () => {
    expect(shortHash("L-12")).toBe("L-12");
    expect(shortHash("0x1234")).toBe("0x1234");
  });
  it("takes the lengths to keep", () => {
    expect(shortHash("0x0123456789abcdef0123456789abcdef", 6, 4)).toBe("0x0123…cdef");
  });
});

describe("formatUtc", () => {
  it("prints unix seconds as UTC, so the server and the browser agree", () => {
    expect(formatUtc(T0)).toBe("14:00:00");
    expect(formatUtc(T0 + 61)).toBe("14:01:01");
    expect(formatUtc(T0, true)).toBe("2026-12-01 14:00:00");
  });
  it("shows zero or garbage as a dash", () => {
    expect(formatUtc(0)).toBe("–");
    expect(formatUtc(Number.NaN)).toBe("–");
  });
});

describe("formatUtcShort", () => {
  it("prints month, day and time, for tables where the year is clear", () => {
    expect(formatUtcShort(T0)).toBe("12-01 14:00:00");
    expect(formatUtcShort(0)).toBe("\u2013");
  });
});

describe("formatLength: the HLD stores lengths in hundredths of a millimetre", () => {
  it("prints millimetres with two decimals", () => {
    expect(formatLength(40)).toBe("0.40 mm");
    expect(formatLength(10000)).toBe("100.00 mm");
    expect(formatLength(7500)).toBe("75.00 mm");
    expect(formatLength(0)).toBe("0.00 mm");
  });
});
