// The "verify it yourself" script for one score: fetch the three inputs by hash, run the pinned pipeline image
// offline, and compare the keccak of its output with the reportHash on the board (HLD section 10, plan task H4).
// The text is pasted into a shell and every value in it came from an untrusted API, so each one is quoted.
import type { Address, Hex } from "@fabswarm/core";

export interface VerifyCommandInput {
  apiUrl: string;
  dockerImage: string; // what `docker run` starts: the verifier's image record
  reportImage: string; // the --image value: the image reference written into the report
  jobId: number;
  designer: Address | string;
  layoutHash: Hex | string;
  draftHash: Hex | string;
  rulesHash: Hex | string;
  reportHash: Hex | string; // what the command's output must hash to
}

const SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

// A token the shell reads as one literal word.
export function shellQuote(s: string): string {
  if (SAFE.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// The comment line is not quoted, so it must not be able to start a new line of commands.
const oneLine = (s: string): string => s.replace(/[\r\n\u2028\u2029]+/g, " ");

export function verifyCommand(i: VerifyCommandInput): string {
  const q = shellQuote;
  const api = q(i.apiUrl.replace(/\/+$/, ""));
  return [
    `curl -fsS ${api}/files/${q(i.layoutHash)} -o layout.kicad_pcb`,
    `curl -fsS ${api}/files/${q(i.draftHash)} -o draft.json`,
    `curl -fsS ${api}/files/${q(i.rulesHash)} -o rules.json`,
    `docker run --rm --network none -v "$PWD":/work -w /work ${q(i.dockerImage)} verify \\`,
    `  --layout layout.kicad_pcb --draft draft.json --rules rules.json \\`,
    `  --image ${q(i.reportImage)} --job ${q(String(i.jobId))} --designer ${q(i.designer)} \\`,
    `  --layout-hash ${q(i.layoutHash)} --draft-hash ${q(i.draftHash)} --rules-hash ${q(i.rulesHash)} > report.json`,
    `openssl dgst -keccak-256 report.json`,
    `# must print ${oneLine(i.reportHash)}`,
  ].join("\n");
}
