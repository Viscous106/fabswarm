// The verifier's report for a layout (HLD 9.3), fetched by its hash. The API is not trusted, so the bytes are
// hashed here and compared with the hash they were asked for.
import { hashBytes, Report } from "@fabswarm/core";

export interface LoadedReport {
  report: Report;
  verified: boolean; // keccak256(bytes) equals the hash on the board
}

export function parseReportFile(bytes: Uint8Array, hash: string): LoadedReport | null {
  try {
    const parsed = Report.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    if (!parsed.success) return null;
    return { report: parsed.data, verified: hashBytes(bytes).toLowerCase() === hash.toLowerCase() };
  } catch {
    return null;
  }
}
