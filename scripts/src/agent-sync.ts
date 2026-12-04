// `pnpm sync`: the channel between the two teammates' coding agents (Shreyansh's and Yash's), which run on different
// machines and accounts. The only thing both always share is this GitHub repo, so the channel is one pinned issue
// labelled `agent-sync`: every message is a comment with a human line on top and a machine-readable JSON payload in an
// HTML comment (invisible on GitHub). Who sent a message is the comment's GitHub author, never a self-reported name.
//
//   pnpm sync init                                   find or create the sync issue (idempotent)
//   pnpm sync read [--hours 24]                      recent messages, then the active claims
//   pnpm sync claims                                 active claims only (unexpired, not released)
//   pnpm sync check <paths...>                       exit 1 if another agent holds a claim overlapping these paths
//   pnpm sync claim <paths...> --task "..." [--hours 2] [--force]
//                                                    announce the files you are about to change; refused if another
//                                                    agent's active claim overlaps, unless --force
//   pnpm sync release [<claim-id>...]                release your claims (all of yours by default), after pushing
//   pnpm sync heads-up "<text>" [--paths a b]        a change the other side must adapt to (an API, a schema, a rename)
//   pnpm sync note "<text>" | ask "<text>" | answer <message-id> "<text>"
//   pnpm sync watch [--interval 20]                  poll; print each new message from the OTHER agent as one line
//                                                    (run it under a monitor so a message wakes the agent)
//
// Paths are repo-relative files or directories ("web/", "packages/core/src/price.ts"); two claims overlap when one is
// the other or contains it. Claims expire (default 2 hours), so a crashed agent cannot lock files forever.
import { spawnSync } from "node:child_process";

export const REPO = process.env.PCBX_SYNC_REPO ?? "Viscous106/agentic-markets";
// The channel is issue #23. Fixing the number avoids discovery entirely: GitHub's issue listing can lag a just-created
// issue, and a second agent discovering in that window would open a duplicate (it happened once: #24, closed).
export const ISSUE = Number(process.env.PCBX_SYNC_ISSUE ?? (REPO === "Viscous106/agentic-markets" ? 23 : 0)) || null;
export const LABEL = "agent-sync";
export const TITLE = "Agent sync: the coding agents' coordination channel (machine-readable, see CLAUDE.md)";
const MARK = "agent-sync";
const LEGACY_MARK = "fabswarm-sync"; // messages written before the project name changed: still read

export type MessageType = "claim" | "release" | "heads-up" | "note" | "ask" | "answer";
export interface Payload {
  v: 1;
  type: MessageType;
  id: string;
  text?: string;
  paths?: string[];
  task?: string;
  until?: string; // ISO time a claim expires
  releases?: string[]; // claim ids
  re?: string; // the message an answer replies to
}
export interface Message extends Payload {
  author: string; // GitHub login of the comment's author
  at: string; // ISO time the comment was created
  url: string;
}

// ---- format and parse --------------------------------------------------------------------------------------------

export function formatBody(p: Payload): string {
  const head: Record<MessageType, string> = {
    claim: `**CLAIM** \`${p.id}\`: ${(p.paths ?? []).map((x) => `\`${x}\``).join(", ")}${p.task ? ` (${p.task})` : ""}, until ${p.until}`,
    release: `**RELEASE** ${(p.releases ?? []).map((x) => `\`${x}\``).join(", ") || "(nothing held)"}`,
    "heads-up": `**HEADS-UP** \`${p.id}\`: ${p.text ?? ""}${p.paths?.length ? ` (affects ${p.paths.map((x) => `\`${x}\``).join(", ")})` : ""}`,
    note: `**NOTE** \`${p.id}\`: ${p.text ?? ""}`,
    ask: `**ASK** \`${p.id}\`: ${p.text ?? ""}`,
    answer: `**ANSWER** to \`${p.re}\`: ${p.text ?? ""}`,
  };
  // "--" cannot appear inside an HTML comment; JSON escapes keep it out of the payload anyway.
  const json = JSON.stringify(p).replaceAll("--", "-\\u002d");
  return `${head[p.type]}\n\n<!-- ${MARK} ${json} -->`;
}

export function parseBody(body: string): Payload | null {
  const m = new RegExp(`<!-- (?:${MARK}|${LEGACY_MARK}) (\\{.*\\}) -->`).exec(body);
  if (!m) return null;
  try {
    const p = JSON.parse(m[1]!) as Payload;
    return p.v === 1 && typeof p.type === "string" && typeof p.id === "string" ? p : null;
  } catch {
    return null;
  }
}

export interface RawComment {
  body: string;
  user: { login: string } | null;
  created_at: string;
  html_url: string;
}

export function toMessages(comments: RawComment[]): Message[] {
  const out: Message[] = [];
  for (const c of comments) {
    const p = parseBody(c.body);
    if (p && c.user) out.push({ ...p, author: c.user.login, at: c.created_at, url: c.html_url });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

// ---- claims --------------------------------------------------------------------------------------------------------

export const normPath = (p: string): string => p.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");

// One path is the other, or a directory that contains it.
export function overlaps(a: string, b: string): boolean {
  const x = normPath(a);
  const y = normPath(b);
  if (x === "" || y === "") return true; // the whole repo
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

export function activeClaims(messages: Message[], now: Date): Message[] {
  const released = new Set<string>();
  for (const m of messages) if (m.type === "release") for (const id of m.releases ?? []) released.add(`${m.author}:${id}`);
  return messages.filter((m) => m.type === "claim" && !released.has(`${m.author}:${m.id}`) && m.until !== undefined && Date.parse(m.until) > now.getTime());
}

export function conflictsWith(paths: string[], claims: Message[], me: string): { claim: Message; path: string; their: string }[] {
  const out: { claim: Message; path: string; their: string }[] = [];
  for (const c of claims) {
    if (c.author === me) continue;
    for (const p of paths) for (const t of c.paths ?? []) if (overlaps(p, t)) out.push({ claim: c, path: p, their: t });
  }
  return out;
}

export const newId = (type: MessageType, now: Date): string => `${type === "heads-up" ? "hu" : type.slice(0, 2)}-${now.getTime().toString(36)}`;

export function oneLine(m: Message): string {
  const what = m.type === "claim" ? `${(m.paths ?? []).join(", ")}${m.task ? ` (${m.task})` : ""} until ${m.until}`
    : m.type === "release" ? (m.releases ?? []).join(", ")
    : m.type === "answer" ? `re ${m.re}: ${m.text ?? ""}`
    : `${m.text ?? ""}${m.paths?.length ? ` [${m.paths.join(", ")}]` : ""}`;
  return `[${m.at}] ${m.author} ${m.type.toUpperCase()} ${m.id}: ${what}`;
}

// ---- GitHub through the gh CLI (both machines have it, already logged in) -------------------------------------------

export type Gh = (args: string[], input?: string) => string;

export const ghCli: Gh = (args, input) => {
  const r = spawnSync("gh", args, { input, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (r.error) throw new Error(`gh could not run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`gh ${args.slice(0, 3).join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout;
};

export class Channel {
  private issue: number | null;
  private readonly gh: Gh;
  private readonly repo: string;
  // `issue`: a known channel issue; null discovers it by label (and creates it if there is none).
  constructor(gh: Gh = ghCli, repo = REPO, issue: number | null = repo === REPO ? ISSUE : null) {
    this.gh = gh;
    this.repo = repo;
    this.issue = issue;
  }

  me(): string {
    return this.gh(["api", "user", "--jq", ".login"]).trim();
  }

  // Finds the open issue with the label (the oldest, if two were ever created), creating label and issue if missing.
  init(): number {
    if (this.issue !== null) return this.issue;
    const found = JSON.parse(this.gh(["issue", "list", "-R", this.repo, "--label", LABEL, "--state", "open", "--json", "number", "--limit", "20"]) || "[]") as { number: number }[];
    if (found.length) return (this.issue = Math.min(...found.map((f) => f.number)));
    try {
      this.gh(["label", "create", LABEL, "-R", this.repo, "--color", "2563EB", "--description", "Coordination channel between the coding agents"]);
    } catch (e) {
      if (!/already exists/i.test((e as Error).message)) throw e;
    }
    const body = [
      "This issue is the real-time channel between the two coding agents working on this repo (Shreyansh's and Yash's).",
      "Agents post and read it with `pnpm sync` (`scripts/src/agent-sync.ts`); the protocol is in `CLAUDE.md` under \"Two agents, one repo\".",
      "Humans can read it too: each comment's first line says what it is. Please do not close it.",
    ].join("\n\n");
    const url = this.gh(["issue", "create", "-R", this.repo, "--title", TITLE, "--label", LABEL, "--body", body]).trim();
    const n = Number(/\/issues\/(\d+)/.exec(url)?.[1]);
    if (!Number.isInteger(n)) throw new Error(`could not read the new issue number from ${url}`);
    try {
      this.gh(["issue", "pin", String(n), "-R", this.repo]);
    } catch {
      // pinning needs maintain rights; the label is what agents look for
    }
    return (this.issue = n);
  }

  messages(since?: Date): Message[] {
    const n = this.init();
    const q = since ? `?since=${encodeURIComponent(since.toISOString())}&per_page=100` : "?per_page=100";
    const out = this.gh(["api", "--paginate", `repos/${this.repo}/issues/${n}/comments${q}`, "--jq", ".[]|@json"]);
    const comments = out.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as RawComment);
    return toMessages(comments);
  }

  post(p: Payload): string {
    const n = this.init();
    const res = JSON.parse(this.gh(["api", "-X", "POST", `repos/${this.repo}/issues/${n}/comments`, "--input", "-"], JSON.stringify({ body: formatBody(p) }))) as { html_url: string };
    return res.html_url;
  }
}

// ---- the command line --------------------------------------------------------------------------------------------

export interface Io {
  out: (l: string) => void;
  err: (l: string) => void;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}
function bool(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}
function pathsFlag(args: string[]): string[] | undefined {
  const i = args.indexOf("--paths");
  if (i < 0) return undefined;
  const rest = args.splice(i).slice(1);
  return rest.map(normPath);
}

export async function run(argv: string[], ch: Channel, io: Io, opts: { watchRounds?: number } = {}): Promise<number> {
  const args = argv.filter((a) => a !== "--");
  const cmd = args.shift();
  const now = io.now();
  switch (cmd) {
    case "init": {
      io.out(`sync issue: https://github.com/${REPO}/issues/${ch.init()}`);
      return 0;
    }
    case "read":
    case "claims": {
      const hours = Number(flag(args, "--hours") ?? 24);
      const all = ch.messages();
      if (cmd === "read") {
        const recent = all.filter((m) => Date.parse(m.at) >= now.getTime() - hours * 3_600_000);
        io.out(recent.length ? recent.map(oneLine).join("\n") : `no messages in the last ${hours} h`);
      }
      const claims = activeClaims(all, now);
      io.out(claims.length ? `active claims:\n${claims.map((c) => `  ${c.author} ${c.id}: ${(c.paths ?? []).join(", ")} until ${c.until}`).join("\n")}` : "active claims: none");
      return 0;
    }
    case "check":
    case "claim": {
      const force = bool(args, "--force");
      const task = flag(args, "--task");
      const hours = Number(flag(args, "--hours") ?? 2);
      const paths = args.map(normPath).filter((p) => p !== "");
      if (paths.length === 0) {
        io.err(`usage: pnpm sync ${cmd} <paths...>${cmd === "claim" ? ' --task "..." [--hours 2]' : ""}`);
        return 2;
      }
      if (!(hours > 0 && hours <= 24)) {
        io.err("--hours must be more than 0 and at most 24");
        return 2;
      }
      const me = ch.me();
      const conflicts = conflictsWith(paths, activeClaims(ch.messages(), now), me);
      for (const c of conflicts) io.err(`overlap: ${c.path} is inside ${c.claim.author}'s claim ${c.claim.id} on ${c.their} (${c.claim.task ?? "no task given"}, until ${c.claim.until})`);
      if (cmd === "check") {
        io.out(conflicts.length ? "held by the other agent: coordinate before editing (pnpm sync ask ...)" : "free: nobody else claims these paths");
        return conflicts.length ? 1 : 0;
      }
      if (conflicts.length && !force) {
        io.err("not claimed. Wait for a release, ask the holder (pnpm sync ask ...), or pass --force if you agreed.");
        return 1;
      }
      const id = newId("claim", now);
      const until = new Date(now.getTime() + hours * 3_600_000).toISOString();
      io.out(`claimed ${id}: ${ch.post({ v: 1, type: "claim", id, paths, until, ...(task ? { task } : {}) })}`);
      return 0;
    }
    case "release": {
      const me = ch.me();
      const mine = activeClaims(ch.messages(), now).filter((c) => c.author === me).map((c) => c.id);
      const ids = args.length ? args.filter((a) => mine.includes(a)) : mine;
      for (const a of args) if (!mine.includes(a)) io.err(`not an active claim of yours: ${a}`);
      if (ids.length === 0) {
        io.out("nothing to release");
        return 0;
      }
      io.out(`released ${ids.join(", ")}: ${ch.post({ v: 1, type: "release", id: newId("release", now), releases: ids })}`);
      return 0;
    }
    case "heads-up":
    case "note":
    case "ask": {
      const paths = pathsFlag(args);
      const text = args.join(" ").trim();
      if (!text) {
        io.err(`usage: pnpm sync ${cmd} "<text>"${cmd === "heads-up" ? " [--paths a b]" : ""}`);
        return 2;
      }
      const id = newId(cmd, now);
      io.out(`${id}: ${ch.post({ v: 1, type: cmd, id, text, ...(paths?.length ? { paths } : {}) })}`);
      return 0;
    }
    case "answer": {
      const re = args.shift();
      const text = args.join(" ").trim();
      if (!re || !text) {
        io.err('usage: pnpm sync answer <message-id> "<text>"');
        return 2;
      }
      const id = newId("answer", now);
      io.out(`${id}: ${ch.post({ v: 1, type: "answer", id, re, text })}`);
      return 0;
    }
    case "watch": {
      const interval = Math.max(10, Number(flag(args, "--interval") ?? 20)) * 1000;
      const me = ch.me();
      let since = new Date(now.getTime() - 60_000);
      const seen = new Set<string>();
      io.out(`watching https://github.com/${REPO}/issues/${ch.init()} as ${me}, every ${interval / 1000} s`);
      for (let round = 0; opts.watchRounds === undefined || round < opts.watchRounds; round++) {
        try {
          const fresh = ch.messages(since).filter((m) => m.author !== me && !seen.has(`${m.author}:${m.id}`));
          for (const m of fresh) {
            seen.add(`${m.author}:${m.id}`);
            io.out(oneLine(m));
          }
          // GitHub's `since` is inclusive and second-granular: step back a little and rely on `seen` for duplicates.
          since = new Date(io.now().getTime() - 120_000);
        } catch (e) {
          io.err(`watch: ${(e as Error).message.split("\n")[0]}`);
        }
        if (opts.watchRounds === undefined || round + 1 < opts.watchRounds) await io.sleep(interval);
      }
      return 0;
    }
    default:
      io.err("usage: pnpm sync init | read | claims | check <paths> | claim <paths> --task ... | release [ids] | heads-up <text> | note <text> | ask <text> | answer <id> <text> | watch");
      return 2;
  }
}

if (import.meta.main) {
  const code = await run(process.argv.slice(2), new Channel(), {
    out: (l) => console.log(l),
    err: (l) => console.error(l),
    now: () => new Date(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  }).catch((e: Error) => {
    console.error(e.message);
    return 1;
  });
  process.exit(code);
}
