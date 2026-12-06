// What each page needs, fetched in as few round trips as possible and arranged by the pure modules. Fetches
// that do not depend on each other run together (Promise.all); the second wave (reports, rate-card history)
// starts as soon as the first says which ones. `memo` is React's cache() on the server, so the layout and the
// page share one events fetch per request; tests pass the default, which does not cache.
import { Draft, hashBytes, orderOf, RemoteError, Rules, type JobView, type Order, type RateCard } from "@fabswarm/core";
import { ApiUnavailable, type Api, type ChainInfo } from "./api.ts";
import type { ChainBalances } from "./chainBalances.ts";
import type { ChainRatings, ChainTrust, JobTrust } from "./trust.ts";
import { agentCards, lanesOf, marketFeed, marketStats, type AgentCard, type AgentRating, type FeedItem, type MarketStats } from "./market.ts";
import { boardRows, type BoardRow } from "./board.ts";
import { artFromBytes, layoutEntries, type BoardArt, type LayoutEntry } from "./boardArt.ts";
import { asPayment, lastSeq, quotesOf, type PaymentData, type QuoteEvent } from "./events.ts";
import { buildFlow, type FlowGroup } from "./flow.ts";
import { RECORD, verifierName } from "./keys.ts";
import { applyEscrow, applyX402, buildReceipts, latestRefusal, type CardVersion, type LatestRefusal, type Receipt } from "./quotes.ts";
import { parseCardHistory, parseRateCard, parseRules, rateCardHash, type CardHistoryEntry } from "./registry.ts";
import { parseReportFile, type LoadedReport } from "./reports.ts";
import { buildTimeline, type TimelineStep } from "./timeline.ts";
import {
  describeAddress, describeName, isSimulated, loadNameBook, normalizeAccount, type NameBook, type Party,
} from "./names.ts";

export interface LoaderConfig {
  publicApiUrl: string; // what a person's browser or shell can reach (links, copyable commands)
  rootName: string; // fabswarm.eth
  chainBalances?: ChainBalances | null; // chain mode: balances read from the node (lib/chainBalances.ts); null = not configured
  chainTrust?: ChainTrust | null; // chain mode: ratings and escrow locks read from the contracts (lib/trust.ts); null = not configured
  chainRatings?: ChainRatings | null; // chain mode with PCBX_RATINGS_ADDRESS: the agent directory's ratings
}

// One gallery card: a revealed layout, drawn when its file could be read (and re-hashed to the hash on chain).
export interface GalleryCard {
  entry: LayoutEntry;
  art: BoardArt | null;
  missing: string | null; // why there is no drawing
}
export interface GalleryPage {
  cards: GalleryCard[];
  jobs: number; // jobs with at least one revealed layout
  winners: number;
  drawn: number;
}

// Layout files are content-addressed, so a drawing made once is right forever: keep the parsed ones for the process.
const artCache = new Map<string, BoardArt>();

export type Memo = <T>(fn: () => Promise<T>) => () => Promise<T>;
const noMemo: Memo = (fn) => fn;

export interface Shell {
  lastSeq: number;
  down: boolean;
  manufacturers: { name: string; simulated: boolean }[]; // for the navigation
}
export interface BoardPage {
  rows: BoardRow[];
  manufacturers: Party[];
  latestRefusal: LatestRefusal | null;
  lastSeq: number;
}
export interface JobPage {
  job: JobView;
  order: Order | null; // the draft's order (or the default when the draft names none); null if the draft is unreadable
  limits: Draft["limits"] | null; // the draft's size limits and any declared board spec; null if the draft is unreadable
  steps: TimelineStep[];
  receipts: Receipt[];
  winnerReport: LoadedReport | null;
  winnerReportHash: string | null;
  names: NameBook;
  // chain mode with PCBX_RATINGS_ADDRESS / PCBX_ESCROW_ADDRESS: what the contracts say; null when not configured or failed (trustNote)
  trust: JobTrust | null;
  trustNote: string | null;
  lastSeq: number;
}
export interface FlowPage {
  groups: FlowGroup[];
  balances: { party: Party; balance: number }[];
  chain: ChainInfo | null; // chain mode: balances are on the chain, not on the (empty) local ledger
  // chain mode: what the node says, at `block`; null when this server cannot ask a node (no RPC URL) or the node failed (`note`)
  chainBalances: { block: number; rows: { party: Party; balance: number; exact: boolean }[] } | null;
  chainBalancesNote: string | null;
  lastSeq: number;
}
export interface MarketPage {
  stats: MarketStats;
  lanes: ReturnType<typeof lanesOf>;
  agents: AgentCard[];
  feed: FeedItem[];
  ratingsNote: string | null; // why the directory shows no ratings, when the chain read failed
  ratingsOn: boolean;
  lastSeq: number;
}
export interface NamePage {
  name: string;
  party: Party;
  address: string | null;
  context: string | null;
  class: string | null;
  endpoint: string | null;
  hederaAccount: string | null;
  description: string | null;
  rules: Rules | null;
  rulesRaw: string | null;
  card: RateCard | null;
  cardRaw: string | null;
  cardHash: string | null;
  history: CardHistoryEntry[];
  quotes: QuoteEvent[];
  verifier: { price: string | null; image: string | null } | null;
  lastSeq: number;
}

export function createLoaders(api: Api, cfg: LoaderConfig, memo: Memo = noMemo) {
  const events = memo(() => api.events());
  const jobs = memo(() => api.listJobs());
  const chain = memo(() => api.chain());
  const names = memo(async () => {
    const c = await chain();
    return loadNameBook({ getText: api.text, getAddress: api.address }, cfg.rootName, { escrowAddresses: c ? [c.contract] : [] });
  });
  const unique = <T>(xs: T[]): T[] => [...new Set(xs)];

  async function loadReport(hash: string): Promise<LoadedReport | null> {
    const bytes = await api.file(hash);
    return bytes === null ? null : parseReportFile(bytes, hash);
  }

  // A JSON file by its hash, re-hashed here (the API is never trusted) and parsed strictly; null if any step fails.
  async function loadJsonFile<T>(hash: string, schema: { safeParse(x: unknown): { success: true; data: T } | { success: false } }): Promise<T | null> {
    const bytes = await api.file(hash);
    if (bytes === null || hashBytes(bytes).toLowerCase() !== hash.toLowerCase()) return null;
    try {
      const r = schema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
      return r.success ? r.data : null;
    } catch {
      return null;
    }
  }

  async function layoutArt(hash: string): Promise<{ art: BoardArt | null; missing: string | null }> {
    const hit = artCache.get(hash.toLowerCase());
    if (hit) return { art: hit, missing: null };
    const bytes = await api.file(hash);
    if (bytes === null) return { art: null, missing: "This API does not store the layout file" };
    if (hashBytes(bytes).toLowerCase() !== hash.toLowerCase()) return { art: null, missing: "The file does not match its hash" };
    const art = artFromBytes(bytes);
    if (!art) return { art: null, missing: "Not a readable board" };
    if (artCache.size > 500) artCache.clear();
    artCache.set(hash.toLowerCase(), art);
    return { art, missing: null };
  }

  return {
    // Revealed layouts as gallery cards (all jobs, or one), each drawn from its own file. A file that cannot be fetched
    // or does not hash right gets a card that says so; it is never replaced by a stand-in picture.
    async loadGallery(jobId?: number, limit = 60): Promise<GalleryPage> {
      const [list, evs, book] = await Promise.all([jobs(), events(), names()]);
      const entries = layoutEntries(evs, book, list, jobId).slice(0, limit);
      const cards: GalleryCard[] = [];
      for (let i = 0; i < entries.length; i += 6) {
        const batch = entries.slice(i, i + 6);
        const arts = await Promise.all(batch.map((e) => layoutArt(e.layoutHash).catch(() => ({ art: null, missing: "The layout file could not be read" }))));
        batch.forEach((entry, k) => cards.push({ entry, ...arts[k]! }));
      }
      // drawn boards first (a gallery is for looking), each group still newest job first
      cards.sort((a, b) => Number(b.art !== null) - Number(a.art !== null));
      return {
        cards,
        jobs: new Set(entries.map((e) => e.jobId)).size,
        winners: entries.filter((e) => e.winner).length,
        drawn: cards.filter((c) => c.art !== null).length,
      };
    },

    // The layout's one question: where does the live stream start. An unreachable API must not break the chrome.
    async loadShell(): Promise<Shell> {
      try {
        const [evs, book] = await Promise.all([events(), names()]);
        const manufacturers = book.records
          .filter((r) => r.role === "manufacturer")
          .map((r) => ({ name: r.name, simulated: describeName(book, r.name).simulated }));
        return { lastSeq: lastSeq(evs), down: false, manufacturers };
      } catch (e) {
        if (e instanceof ApiUnavailable || e instanceof RemoteError) return { lastSeq: 0, down: true, manufacturers: [] };
        throw e;
      }
    },

    async loadBoard(): Promise<BoardPage> {
      const [list, evs, book] = await Promise.all([jobs(), events(), names()]);
      return {
        rows: boardRows(list, evs, book),
        manufacturers: book.records.filter((r) => r.role === "manufacturer").map((r) => describeName(book, r.name)),
        latestRefusal: latestRefusal(evs, book),
        lastSeq: lastSeq(evs),
      };
    },

    async loadJob(jobId: number): Promise<JobPage | null> {
      const [job, evs, book, image] = await Promise.all([
        api.getJob(jobId),
        events(),
        names(),
        api.text(verifierName(cfg.rootName), RECORD.verifierImage),
      ]);
      if (job === null) return null;

      const quotes = quotesOf(evs, jobId);
      const quotedNames = unique(quotes.map((q) => q.entry.manufacturer));
      const [reportList, historyList, draft, jobRules, mfrRulesList] = await Promise.all([
        Promise.all(unique(job.scores.map((s) => s.reportHash)).map(async (h) => [h, await loadReport(h)] as const)),
        Promise.all(
          unique(quotes.map((q) => q.entry.manufacturer)).map(
            async (m) => [m, parseCardHistory(await api.history(m, RECORD.rateCard))] as const,
          ),
        ),
        loadJsonFile<Draft>(job.draftHash, Draft),
        loadJsonFile<Rules>(job.rulesHash, Rules),
        Promise.all(quotedNames.map(async (m) => [m, parseRules(await api.text(m, RECORD.rules))] as const)),
      ]);
      const order = draft ? orderOf(draft) : null;
      const reports = new Map(reportList);
      const winnerScore = job.winner === null ? undefined : job.scores.find((s) => normalizeAccount(s.designer) === normalizeAccount(job.winner!));
      const winnerReport = winnerScore ? (reports.get(winnerScore.reportHash) ?? null) : null;

      const reportImages: Record<string, string> = {};
      for (const [hash, r] of reports) if (r) reportImages[hash] = r.report.image;

      const history: Record<string, CardVersion[]> = {};
      for (const [m, entries] of historyList) {
        history[m] = entries.flatMap((e) => (e.card ? [{ block: e.block, card: e.card }] : []));
      }
      const payments: PaymentData[] = evs.filter((e) => e.jobId === jobId).flatMap((e) => {
        const p = asPayment(e);
        return p ? [p] : [];
      });
      let receipts = buildReceipts({ quotes, payments, history, features: winnerReport?.report.features ?? null, book, order, jobRules, mfrRules: Object.fromEntries(mfrRulesList) });
      receipts = applyX402(receipts, job.prints); // an x402 print: paid before the print, recorded on the board's PrintStarted

      let trust: JobTrust | null = null;
      let trustNote: string | null = null;
      if (cfg.chainTrust) {
        const c = await chain();
        if (c) {
          const mfrs = receipts.map((r) => r.manufacturer.address).filter((a): a is string => typeof a === "string");
          try {
            const t = await cfg.chainTrust(jobId, mfrs, c);
            // the lock transaction is the payment reference on the board's PrintStarted from that manufacturer
            const locks = t.locks.map((l) => ({
              ...l,
              lockTx: job.prints.find((p) => p.type === "PrintStarted" && normalizeAccount(p.manufacturer) === normalizeAccount(l.payee) && /^0x[0-9a-fA-F]{64}$/.test(p.ref))?.ref ?? null,
            }));
            trust = { ...t, locks };
            receipts = applyEscrow(receipts, locks);
          } catch (e) {
            trustNote = e instanceof Error ? e.message : "the chain node did not answer";
          }
        }
      }

      return {
        job,
        steps: buildTimeline(job, evs, { names: book, apiUrl: cfg.publicApiUrl, image: image ?? undefined, reportImages }),
        order,
        limits: draft ? draft.limits : null,
        receipts,
        winnerReport,
        winnerReportHash: winnerScore?.reportHash ?? null,
        names: book,
        trust,
        trustNote,
        lastSeq: lastSeq(evs),
      };
    },

    chain,

    async loadMarket(): Promise<MarketPage> {
      const [list, evs, book, c] = await Promise.all([jobs(), events(), names(), chain()]);
      const rows = boardRows(list, evs, book);
      let ratings = new Map<string, AgentRating>();
      let ratingsNote: string | null = null;
      const ratingsOn = Boolean(c && cfg.chainRatings);
      if (c && cfg.chainRatings) {
        const subjects = book.records.flatMap((r) => (r.address && (r.role === "designer" || r.role === "manufacturer") ? [{ address: r.address, role: r.role }] : []));
        try {
          ratings = await cfg.chainRatings(subjects);
        } catch (e) {
          ratingsNote = e instanceof Error ? e.message : "the chain node did not answer";
        }
      }
      const agents = agentCards(book, evs, rows, ratings);
      return { stats: marketStats(rows, agents), lanes: lanesOf(rows), agents, feed: marketFeed(evs, book, 30), ratingsNote, ratingsOn, lastSeq: lastSeq(evs) };
    },

    async loadFlow(): Promise<FlowPage> {
      const [evs, book, c] = await Promise.all([events(), names(), chain()]);
      const balances = c ? [] : await api.balances();
      const groups = buildFlow(evs, book);
      let chainBalances: FlowPage["chainBalances"] = null;
      let chainBalancesNote: string | null = null;
      if (c && cfg.chainBalances) {
        // every party that sent or received in the flow, and the escrow contract
        const addrs = [c.contract, ...groups.flatMap((g) => g.rows.flatMap((row) => [row.from.address, row.to?.address]))].filter((a): a is string => typeof a === "string");
        try {
          const r = await cfg.chainBalances(addrs, c);
          chainBalances = {
            block: r.block,
            rows: r.balances
              .filter((b) => b.balance > 0 || b.address === c.contract.toLowerCase())
              .sort((a, b) => b.balance - a.balance)
              .map((b) => ({ party: describeAddress(book, b.address), balance: b.balance, exact: b.exact })),
          };
        } catch (e) {
          chainBalancesNote = e instanceof Error ? e.message : "the chain node did not answer";
        }
      }
      return {
        groups,
        chain: c,
        chainBalances,
        chainBalancesNote,
        balances: balances
          .filter((b) => b.balance > 0)
          .sort((a, b) => b.balance - a.balance)
          .map((b) => ({ party: describeAddress(book, b.address), balance: b.balance })),
        lastSeq: lastSeq(evs),
      };
    },

    async loadName(name: string): Promise<NamePage | null> {
      const text = (key: string) => api.text(name, key);
      const [book, evs, address, context, cls, endpoint, hedera, description, rulesRaw, cardRaw, history, vPrice, vImage] = await Promise.all([
        names(),
        events(),
        api.address(name),
        text(RECORD.agentContext),
        text(RECORD.class),
        text(RECORD.endpoint),
        text(RECORD.hederaAccount),
        text(RECORD.description),
        text(RECORD.rules),
        text(RECORD.rateCard),
        api.history(name, RECORD.rateCard),
        text(RECORD.verifierPrice),
        text(RECORD.verifierImage),
      ]);
      const known = [address, context, cls, endpoint, hedera, description, rulesRaw, cardRaw, vPrice, vImage].some((x) => x !== null);
      if (!known && history.length === 0) return null;
      const card = parseRateCard(cardRaw);
      return {
        name,
        party: { ...describeName(book, name), simulated: isSimulated(context) },
        address,
        context,
        class: cls,
        endpoint,
        hederaAccount: hedera,
        description,
        rules: parseRules(rulesRaw),
        rulesRaw,
        card,
        cardRaw,
        cardHash: card ? rateCardHash(card) : null,
        history: parseCardHistory(history),
        quotes: quotesOf(evs).filter((q) => q.entry.manufacturer === name),
        verifier: vPrice !== null || vImage !== null ? { price: vPrice, image: vImage } : null,
        lastSeq: lastSeq(evs),
      };
    },
  };
}

export type Loaders = ReturnType<typeof createLoaders>;
