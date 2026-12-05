// The marketplace view (/market): every job by phase, every registered agent with what it has done, and the latest events
// as plain sentences. Built only from the API's job list and event log plus the registry (and, in chain mode, the Ratings
// contract), the same sources as every other page, so nothing here is a separate copy that could drift.
import type { BoardEvent, JobState } from "@fabswarm/core";
import type { BoardRow } from "./board.ts";
import { asPayment, asQuote, bool, int, str } from "./events.ts";
import { formatHbar } from "./money.ts";
import { describeAddress, describeName, normalizeAccount, type NameBook, type Party, type Role } from "./names.ts";

export type LaneId = "open" | "scoring" | "ready" | "printing" | "done" | "refunded";
export const LANES: readonly { id: LaneId; title: string; help: string; states: readonly JobState[] }[] = [
  { id: "open", title: "Open for designs", help: "designers commit, then reveal", states: ["Commit", "Reveal"] },
  { id: "scoring", title: "Scoring", help: "the verifier checks every layout", states: ["Scoring"] },
  { id: "ready", title: "Ready to print", help: "winner paid; quotes being checked", states: ["Finalized"] },
  { id: "printing", title: "Printing", help: "a manufacturer is making it", states: ["Printing"] },
  { id: "done", title: "Done", help: "board made, photo posted", states: ["Done"] },
  { id: "refunded", title: "Refunded", help: "no layout passed", states: ["Refunded"] },
];

export function lanesOf(rows: readonly BoardRow[]): { id: LaneId; title: string; help: string; rows: BoardRow[] }[] {
  return LANES.map((l) => ({ id: l.id, title: l.title, help: l.help, rows: rows.filter((r) => l.states.includes(r.job.state)) }));
}

export interface AgentRating {
  count: number;
  average: number | null;
}
export interface AgentCard {
  party: Party;
  role: Role;
  // designers: committed, revealed, passed, won; manufacturers: quotes ok / refused, prints started / done; verifier: scores posted
  stats: { label: string; value: number }[];
  earned: number; // tinybars received in payments the log shows (bounty awards, fees, prints)
  lastActive: number | null; // unix seconds of its latest event
  rating: AgentRating | null; // chain mode with the Ratings contract; null otherwise
}

const same = (a: string | null | undefined, b: string | null): boolean => !!a && !!b && normalizeAccount(a) === normalizeAccount(b);

export function agentCards(book: NameBook, events: readonly BoardEvent[], rows: readonly BoardRow[], ratings: ReadonlyMap<string, AgentRating> = new Map()): AgentCard[] {
  const order: Role[] = ["designer", "manufacturer", "verifier"];
  const cards = book.records
    .filter((r) => order.includes(r.role))
    .map((r) => {
      const addr = r.address ? normalizeAccount(r.address) : null;
      const party = describeName(book, r.name);
      const mine = (e: BoardEvent, key: string) => same(str(e.data, key), addr);
      const count = (pred: (e: BoardEvent) => boolean) => events.filter(pred).length;
      let last: number | null = null;
      for (const e of events) {
        const d = e.data;
        const touches = ["designer", "manufacturer", "verifier", "winner", "client", "from", "to"].some((k) => same(str(d, k), addr));
        const quotedBy = asQuote(e)?.entry.manufacturer === r.name;
        if ((touches || quotedBy) && (last === null || e.ts > last)) last = e.ts;
      }
      const earned = events.reduce((sum, e) => {
        const p = asPayment(e);
        return p && same(p.to, addr) ? sum + p.amount : sum;
      }, 0);
      let stats: AgentCard["stats"];
      if (r.role === "designer") {
        stats = [
          { label: "committed", value: count((e) => e.type === "Committed" && mine(e, "designer")) },
          { label: "revealed", value: count((e) => e.type === "Revealed" && mine(e, "designer")) },
          { label: "passed", value: count((e) => e.type === "Scored" && mine(e, "designer") && bool(e.data, "pass") === true) },
          { label: "won", value: rows.filter((row) => same(row.job.winner, addr)).length },
        ];
      } else if (r.role === "manufacturer") {
        const quotes = events.map(asQuote).filter((q) => q?.entry.manufacturer === r.name);
        stats = [
          { label: "quotes ok", value: quotes.filter((q) => q?.entry.ok).length },
          { label: "refused", value: quotes.filter((q) => q && !q.entry.ok).length },
          { label: "prints", value: count((e) => e.type === "PrintStarted" && mine(e, "manufacturer")) },
          { label: "done", value: count((e) => e.type === "PrintDone" && mine(e, "manufacturer")) },
        ];
      } else {
        stats = [{ label: "scores posted", value: count((e) => e.type === "Scored") }];
      }
      return { party, role: r.role, stats, earned, lastActive: last, rating: addr ? (ratings.get(addr) ?? null) : null };
    });
  // by role, then the most recently active first, then by name
  return cards.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || (b.lastActive ?? 0) - (a.lastActive ?? 0) || a.party.label.localeCompare(b.party.label));
}

export interface FeedItem {
  seq: number;
  ts: number;
  jobId: number;
  type: BoardEvent["type"];
  actor: Party | null;
  text: string; // after the actor's name
  tone: "info" | "good" | "bad";
}

const hbar = (t: number | null) => (t === null ? "" : `${formatHbar(t)} HBAR`);

// The latest `limit` events, newest first, each as "<actor> <text>". Unreadable events are skipped, never guessed.
export function marketFeed(events: readonly BoardEvent[], book: NameBook, limit = 30): FeedItem[] {
  const who = (a: string | null) => (a ? describeAddress(book, a) : null);
  const items: FeedItem[] = [];
  for (const e of [...events].sort((a, b) => b.seq - a.seq)) {
    if (items.length >= limit) break;
    const d = e.data;
    const base = { seq: e.seq, ts: e.ts, jobId: e.jobId, type: e.type };
    const job = `job ${e.jobId}`;
    let item: Omit<FeedItem, keyof typeof base> | null = null;
    switch (e.type) {
      case "JobPosted":
        item = { actor: who(str(d, "client")), text: `posted ${job} with a ${hbar(int(d, "bounty"))} bounty`, tone: "info" };
        break;
      case "Committed":
        item = { actor: who(str(d, "designer")), text: `committed a sealed layout to ${job}`, tone: "info" };
        break;
      case "Revealed":
        item = { actor: who(str(d, "designer")), text: `revealed its layout for ${job}`, tone: "info" };
        break;
      case "Scored": {
        const pass = bool(d, "pass");
        const area = int(d, "areaMm2");
        item = { actor: who(str(d, "designer")), text: `was scored on ${job}: ${pass ? "PASS" : "FAIL"}${area !== null ? `, ${area} mm²` : ""}`, tone: pass ? "good" : "bad" };
        break;
      }
      case "Finalized":
        item = str(d, "winner")
          ? { actor: who(str(d, "winner")), text: `won ${job}${int(d, "bounty") !== null ? ` and its ${hbar(int(d, "bounty"))} bounty` : ""}`, tone: "good" }
          : { actor: null, text: `${job} was finalized with no winner`, tone: "bad" };
        break;
      case "Refunded":
        item = { actor: who(str(d, "client")), text: `was refunded for ${job}: no layout passed`, tone: "bad" };
        break;
      case "PrintStarted":
        item = { actor: who(str(d, "manufacturer")), text: `started printing ${job}`, tone: "info" };
        break;
      case "PrintDone":
        item = { actor: who(str(d, "manufacturer")), text: `finished printing ${job} and posted a photo`, tone: "good" };
        break;
      case "Payment": {
        const p = asPayment(e);
        if (p) item = { actor: who(p.from), text: `paid ${hbar(p.amount)} to ${who(p.to)?.label ?? p.to} (${p.reason.replace(/-/g, " ")})`, tone: "info" };
        break;
      }
      case "QuoteLog": {
        const q = asQuote(e);
        if (q) {
          const m = describeName(book, q.entry.manufacturer);
          item = q.entry.ok
            ? { actor: m, text: `quoted ${job}: matches its rate card`, tone: "good" }
            : { actor: m, text: `quoted ${job}: REFUSED (${q.entry.reasons.join(", ")})`, tone: "bad" };
        }
        break;
      }
    }
    if (item) items.push({ ...base, ...item });
  }
  return items;
}

export interface MarketStats {
  jobs: number;
  open: number; // still taking designs
  inFlight: number; // scoring, ready or printing
  done: number;
  lockedBounty: number; // tinybars in bounties not yet paid out or refunded
  agents: Record<Role, number>;
}

export function marketStats(rows: readonly BoardRow[], cards: readonly AgentCard[]): MarketStats {
  const by = (s: readonly JobState[]) => rows.filter((r) => s.includes(r.job.state)).length;
  return {
    jobs: rows.length,
    open: by(["Commit", "Reveal"]),
    inFlight: by(["Scoring", "Finalized", "Printing"]),
    done: by(["Done"]),
    lockedBounty: rows.filter((r) => ["Commit", "Reveal", "Scoring"].includes(r.job.state)).reduce((s, r) => s + r.job.bounty, 0),
    agents: { designer: cards.filter((c) => c.role === "designer").length, manufacturer: cards.filter((c) => c.role === "manufacturer").length, verifier: cards.filter((c) => c.role === "verifier").length },
  };
}
