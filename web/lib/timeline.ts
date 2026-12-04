// One job's timeline: one step per state change in HLD 6.9 (Posted, Committed, Revealed, Scored, Finalized or
// Refunded, PrintStarted, PrintDone), plus the money that moved (Payment events) and the client agent's verdicts
// on quotes (QuoteLog events). Every step carries its proof: a content hash (a file anyone can fetch and
// re-hash), a ledger transaction, or a command that reproduces a result. Pure: pages fetch, this arranges.
import type { Address, BoardEvent, JobView } from "@fabswarm/core";
import { asPayment, asQuote, bool, int, str } from "./events.ts";
import { DEFAULT_PIPELINE_IMAGE } from "./keys.ts";
import { classifyPayment, formatHbar } from "./money.ts";
import { buildNameBook, describeAddress, describeName, normalizeAccount, type NameBook, type Party } from "./names.ts";
import { verifyCommand } from "./verifyCommand.ts";

export type StepKind =
  | "posted"
  | "committed"
  | "revealed"
  | "scored"
  | "finalized"
  | "refunded"
  | "printStarted"
  | "printDone"
  | "payment"
  | "quote";

export interface Proof {
  kind: "hash" | "ledgerTx" | "command";
  value: string;
  file?: boolean; // hash only: true when GET /files/<hash> serves the bytes that hash to it
  label?: string; // hash only: what the hash is of (draft, layout, report...)
}

export interface TimelineStep {
  seq: number; // the event's sequence number
  at: number; // unix seconds
  label: string;
  kind: StepKind;
  tone: "plain" | "bad";
  refused: boolean; // a quote the client agent refused: no payment
  actor: Party | null;
  to: Party | null; // payments: who was paid
  detail: string | null;
  amount: number | null; // tinybars
  mark: string | null; // payments: the HLD's number
  proof: Proof | null; // the main proof
  also: Proof[]; // more proofs for the same step (rules hash, the verify command)
}

export interface TimelineOptions {
  names?: NameBook;
  apiUrl?: string; // where files are served; without it no verify command is offered
  image?: string; // the verifier's image record: what `docker run` starts
  reportImages?: Record<string, string>; // reportHash -> the image written into that report
}

const file = (value: string, label: string): Proof => ({ kind: "hash", value, file: true, label });
const blob = (value: string, label: string): Proof => ({ kind: "hash", value, file: false, label });
const tx = (value: string): Proof => ({ kind: "ledgerTx", value });

export function buildTimeline(job: JobView, events: readonly BoardEvent[], opts: TimelineOptions = {}): TimelineStep[] {
  const book = opts.names ?? buildNameBook([]);
  const mine = events.filter((e) => e.jobId === job.jobId);
  const party = (a: string) => describeAddress(book, a);
  const layoutOf = layoutLookup(job, mine);
  const scored = mine.filter((e) => e.type === "Scored");

  const make = (e: BoardEvent, kind: StepKind, label: string, rest: Partial<TimelineStep> = {}): TimelineStep => ({
    seq: e.seq, at: e.ts, label, kind, tone: "plain", refused: false, actor: null, to: null, detail: null, amount: null, mark: null,
    proof: null, also: [], ...rest,
  });

  const keyed: { key: number; step: TimelineStep }[] = [];
  const posted = mine.find((e) => e.type === "JobPosted");

  for (const e of mine) {
    const d = e.data;
    let step: TimelineStep | null = null;
    let key = e.seq;
    switch (e.type) {
      case "JobPosted": {
        const client = str(d, "client") ?? job.client;
        step = make(e, "posted", "Posted", {
          actor: party(client),
          amount: int(d, "bounty") ?? job.bounty,
          proof: file(str(d, "draftHash") ?? job.draftHash, "draft"),
          also: [file(str(d, "rulesHash") ?? job.rulesHash, "rules")],
        });
        break;
      }
      case "Committed": {
        const designer = str(d, "designer");
        if (designer === null) break;
        step = make(e, "committed", "Committed", { actor: party(designer), proof: blob(str(d, "commitment") ?? "", "commitment") });
        break;
      }
      case "Revealed": {
        const designer = str(d, "designer");
        const layoutHash = str(d, "layoutHash");
        if (designer === null || layoutHash === null) break;
        const order = int(d, "order");
        step = make(e, "revealed", "Revealed", {
          actor: party(designer), detail: order === null ? null : `reveal ${order}`, proof: file(layoutHash, "layout"),
        });
        break;
      }
      case "Scored": {
        const designer = str(d, "designer");
        const reportHash = str(d, "reportHash");
        const pass = bool(d, "pass");
        if (designer === null || reportHash === null || pass === null) break;
        const area = int(d, "areaMm2");
        const also: Proof[] = [];
        const layoutHash = layoutOf(designer);
        if (opts.apiUrl && layoutHash) {
          also.push({
            kind: "command",
            value: verifyCommand({
              apiUrl: opts.apiUrl,
              dockerImage: opts.image ?? DEFAULT_PIPELINE_IMAGE,
              reportImage: opts.reportImages?.[reportHash] ?? opts.image ?? DEFAULT_PIPELINE_IMAGE,
              jobId: job.jobId, designer, layoutHash, draftHash: job.draftHash, rulesHash: job.rulesHash, reportHash,
            }),
          });
        }
        step = make(e, "scored", "Scored", {
          actor: party(designer), detail: pass ? `passed, ${area ?? "?"} mm²` : "did not pass", proof: file(reportHash, "report"), also,
        });
        break;
      }
      case "Finalized": {
        const winner = str(d, "winner");
        if (winner === null) break;
        const winnerArea = scored
          .map((s) => ({ designer: str(s.data, "designer"), area: int(s.data, "areaMm2"), pass: bool(s.data, "pass") }))
          .find((s) => s.designer !== null && normalizeAccount(s.designer) === normalizeAccount(winner) && s.pass)?.area;
        step = make(e, "finalized", "Finalized", {
          actor: party(winner),
          amount: int(d, "bounty"),
          detail: winnerArea == null ? "smallest passing board wins" : `smallest passing board, ${winnerArea} mm² of ${scored.length} scored`,
        });
        break;
      }
      case "Refunded": {
        const client = str(d, "client") ?? job.client;
        step = make(e, "refunded", "Refunded", { actor: party(client), amount: int(d, "bounty"), detail: "no layout passed" });
        break;
      }
      case "PrintStarted": {
        const manufacturer = str(d, "manufacturer");
        const ref = str(d, "paymentRef");
        if (manufacturer === null || ref === null) break;
        step = make(e, "printStarted", "PrintStarted", { actor: party(manufacturer), proof: tx(ref) });
        break;
      }
      case "PrintDone": {
        const manufacturer = str(d, "manufacturer");
        const photo = str(d, "photoHash");
        if (manufacturer === null || photo === null) break;
        step = make(e, "printDone", "PrintDone", { actor: party(manufacturer), proof: file(photo, "photo") });
        break;
      }
      case "Payment": {
        const p = asPayment(e);
        if (!p) break;
        const cls = classifyPayment(p, book);
        step = make(e, "payment", cls.title, { actor: party(p.from), to: party(p.to), amount: p.amount, mark: cls.mark, proof: tx(p.txId) });
        // The API logs the bounty transfer before JobPosted; read it as what follows the posting.
        if (p.reason === "bounty" && posted) key = posted.seq + 0.5;
        break;
      }
      case "QuoteLog": {
        const q = asQuote(e);
        if (!q) break;
        const { entry } = q;
        const reasons = entry.reasons.length > 0 ? ` (${entry.reasons.join(", ")})` : "";
        step = make(e, "quote", entry.ok ? "Quote accepted" : "Quote refused", {
          actor: describeName(book, entry.manufacturer),
          tone: entry.ok ? "plain" : "bad",
          refused: !entry.ok,
          detail: `quoted ${formatHbar(entry.amount)} HBAR, rate card says ${formatHbar(entry.expected)}${reasons}`,
          proof: blob(q.signature, "signature"),
        });
        break;
      }
      default:
        break;
    }
    if (step) keyed.push({ key, step });
  }

  return keyed.sort((a, b) => a.key - b.key).map((k) => k.step);
}

// Where a designer's layout hash is: the job view's reveal, or failing that the Revealed event.
function layoutLookup(job: JobView, mine: readonly BoardEvent[]): (designer: Address | string) => string | null {
  const byDesigner = new Map<string, string>();
  for (const r of job.reveals) byDesigner.set(normalizeAccount(r.designer), r.layoutHash);
  for (const e of mine) {
    if (e.type !== "Revealed") continue;
    const designer = str(e.data, "designer");
    const layoutHash = str(e.data, "layoutHash");
    if (designer !== null && layoutHash !== null && !byDesigner.has(normalizeAccount(designer))) byDesigner.set(normalizeAccount(designer), layoutHash);
  }
  return (designer) => byDesigner.get(normalizeAccount(designer)) ?? null;
}
