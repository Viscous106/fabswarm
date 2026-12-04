import { canonicalBytes, hashBytes } from "@fabswarm/core";
import { describe, expect, it } from "vitest";
import { parseReportFile } from "../lib/reports.ts";
import { D3, DRAFT_HASH, LAYOUT_D3, RULES_HASH } from "./fixtures/addresses.ts";
import { WINNER_FEATURES } from "./fixtures/registry.ts";

const report = {
  v: 1, jobId: 1, designer: D3, layoutHash: LAYOUT_D3, draftHash: DRAFT_HASH, rulesHash: RULES_HASH, image: "fabswarm-pipeline:dev",
  checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true },
  features: WINNER_FEATURES, pass: true,
};
const bytes = canonicalBytes(report);
const hash = hashBytes(bytes);

describe("parseReportFile", () => {
  it("reads a report and re-hashes the bytes: the page recomputes the hash itself", () => {
    const r = parseReportFile(bytes, hash);
    expect(r?.verified).toBe(true);
    expect(r?.report.features.areaMm2).toBe(812);
    expect(r?.report.image).toBe("fabswarm-pipeline:dev");
  });

  it("flags bytes that do not hash to the hash they were fetched by", () => {
    const tampered = canonicalBytes({ ...report, features: { ...WINNER_FEATURES, areaMm2: 1 } });
    const r = parseReportFile(tampered, hash);
    expect(r?.verified).toBe(false);
    expect(r?.report.features.areaMm2).toBe(1);
  });

  it("is null for something that is not a report", () => {
    expect(parseReportFile(new TextEncoder().encode("not json"), hash)).toBeNull();
    expect(parseReportFile(canonicalBytes({ v: 1 }), hash)).toBeNull();
  });
});
