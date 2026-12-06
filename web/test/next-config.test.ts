// The security headers every page gets (6 Dec test ISS-002: the hosted control panel sent none, so another site could frame it).
import { describe, expect, it } from "vitest";
import config from "../next.config.ts";

describe("next.config headers", () => {
  it("every path: no framing, nosniff, a referrer policy and HSTS", async () => {
    const rules = await config.headers!();
    const all = rules.find((r) => r.source === "/:path*");
    const h = Object.fromEntries((all?.headers ?? []).map((x) => [x.key.toLowerCase(), x.value]));
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["content-security-policy"]).toBe("frame-ancestors 'none'");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["strict-transport-security"]).toMatch(/max-age=\d+/);
  });
});
