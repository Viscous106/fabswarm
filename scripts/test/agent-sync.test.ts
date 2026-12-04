import { describe, expect, test } from "vitest";
import {
  activeClaims, Channel, conflictsWith, formatBody, type Gh, type Io, LABEL, type Message, normPath, overlaps, parseBody, type RawComment, run, toMessages,
} from "../src/agent-sync.ts";

// A fake GitHub: one repo with issues and comments, driven through the same gh arguments the real CLI gets.
function fakeGitHub(login: { current: string }) {
  const issues: { number: number; labels: string[]; state: string }[] = [];
  const comments: Record<number, RawComment[]> = {};
  let clock = Date.parse("2026-12-03T10:00:00Z");
  const calls: string[][] = [];
  const gh: Gh = (args, input) => {
    calls.push(args);
    const [a, b] = args;
    if (a === "api" && b === "user") return `${login.current}\n`;
    if (a === "issue" && b === "list") return JSON.stringify(issues.filter((i) => i.state === "open" && i.labels.includes(LABEL)).map((i) => ({ number: i.number })));
    if (a === "label" && b === "create") return "";
    if (a === "issue" && b === "create") {
      const n = issues.length + 7;
      issues.push({ number: n, labels: [LABEL], state: "open" });
      comments[n] = [];
      return `https://github.com/x/y/issues/${n}\n`;
    }
    if (a === "issue" && b === "pin") return "";
    if (a === "api" && args.includes("POST")) {
      const n = Number(/issues\/(\d+)\/comments/.exec(args.join(" "))![1]);
      const body = (JSON.parse(input!) as { body: string }).body;
      clock += 1000;
      const c = { body, user: { login: login.current }, created_at: new Date(clock).toISOString(), html_url: `https://github.com/x/y/issues/${n}#c${comments[n]!.length}` };
      comments[n]!.push(c);
      return JSON.stringify(c);
    }
    if (a === "api" && b === "--paginate") {
      const path = args[2]!;
      const n = Number(/issues\/(\d+)\/comments/.exec(path)![1]);
      const since = /since=([^&]+)/.exec(path)?.[1];
      const list = (comments[n] ?? []).filter((c) => !since || c.created_at >= decodeURIComponent(since));
      return list.map((c) => JSON.stringify(c)).join("\n");
    }
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return { gh, issues, comments, calls, tick: (ms: number) => (clock += ms), now: () => new Date(clock) };
}

function io(now: () => Date) {
  const out: string[] = [];
  const err: string[] = [];
  const i: Io = { out: (l) => out.push(l), err: (l) => err.push(l), now, sleep: async () => {} };
  return { i, out, err };
}

describe("message format", () => {
  test("a human line on top, the payload hidden in an HTML comment, and it parses back", () => {
    const p = { v: 1 as const, type: "claim" as const, id: "cl-1", paths: ["web/"], task: "theme -- fixes", until: "2026-12-03T12:00:00.000Z" };
    const body = formatBody(p);
    expect(body.split("\n")[0]).toMatch(/^\*\*CLAIM\*\* `cl-1`: `web\/` \(theme -- fixes\)/);
    expect(body).toMatch(/<!-- agent-sync \{.*\} -->$/);
    expect(body.slice(body.indexOf("<!--") + 4, body.lastIndexOf("-->"))).not.toContain("--"); // still a valid HTML comment
    expect(parseBody(body)).toEqual(p);
    // messages written before the project name changed (fabswarm-sync) are still read
    expect(parseBody(body.replace("agent-sync", "fabswarm-sync"))).toEqual(p);
  });
  test("ordinary comments and broken payloads are ignored", () => {
    expect(parseBody("just a human comment")).toBeNull();
    expect(parseBody("<!-- agent-sync {not json} -->")).toBeNull();
    expect(toMessages([{ body: "hi", user: { login: "a" }, created_at: "t", html_url: "u" }])).toEqual([]);
  });
});

describe("claims", () => {
  test("paths overlap when one is the other or contains it", () => {
    expect(overlaps("web", "web/app/page.tsx")).toBe(true);
    expect(overlaps("web/app/page.tsx", "web/")).toBe(true);
    expect(overlaps("./packages\\core\\src", "packages/core/src/price.ts")).toBe(true);
    expect(overlaps("web/app", "web/lib")).toBe(false);
    expect(overlaps("packages/core", "packages/core-extra")).toBe(false);
    expect(normPath("./a/b/")).toBe("a/b");
  });

  const msg = (over: Partial<Message>): Message => ({ v: 1, type: "claim", id: "x", author: "yash", at: "2026-12-03T10:00:00Z", url: "", ...over });
  test("a claim is active until it expires or its author releases it; nobody else can release it", () => {
    const now = new Date("2026-12-03T11:00:00Z");
    const all = [
      msg({ id: "a", paths: ["web/"], until: "2026-12-03T12:00:00Z" }),
      msg({ id: "b", paths: ["x/"], until: "2026-12-03T10:30:00Z" }), // expired
      msg({ id: "c", paths: ["y/"], until: "2026-12-03T12:00:00Z" }),
      msg({ type: "release", id: "r1", releases: ["c"] }),
      msg({ type: "release", id: "r2", releases: ["a"], author: "shrey" }), // not the author's: no effect
    ];
    expect(activeClaims(all, now).map((c) => c.id)).toEqual(["a"]);
    expect(conflictsWith(["web/app/page.tsx"], activeClaims(all, now), "shrey")).toHaveLength(1);
    expect(conflictsWith(["web/app/page.tsx"], activeClaims(all, now), "yash")).toHaveLength(0); // your own claim never blocks you
  });
});

describe("the commands, end to end against a fake GitHub", () => {
  test("init creates the labelled issue once; later runs and the other agent find the same one", async () => {
    const who = { current: "shreyansh-malviya" };
    const g = fakeGitHub(who);
    const o = io(g.now);
    expect(await run(["init"], new Channel(g.gh, "x/y"), o.i)).toBe(0);
    expect(await run(["init"], new Channel(g.gh, "x/y"), o.i)).toBe(0);
    who.current = "Viscous106";
    expect(await run(["init"], new Channel(g.gh, "x/y"), o.i)).toBe(0);
    expect(g.issues).toHaveLength(1);
    expect(o.out.every((l) => /\/issues\/7$/.test(l))).toBe(true);
  });

  test("a fixed issue number is used as is: no listing, no creation", async () => {
    const g = fakeGitHub({ current: "a" });
    const o = io(g.now);
    expect(await run(["init"], new Channel(g.gh, "x/y", 23), o.i)).toBe(0);
    expect(o.out[0]).toMatch(/\/issues\/23$/);
    expect(g.calls.filter((c) => c[0] === "issue")).toHaveLength(0);
  });

  test("a claim blocks the other agent's overlapping claim until it is released", async () => {
    const who = { current: "Viscous106" };
    const g = fakeGitHub(who);
    const ch = new Channel(g.gh, "x/y");
    const y = io(g.now);
    expect(await run(["claim", "packages/agent-kit/", "--task", "x402 buyer side"], ch, y.i)).toBe(0);

    who.current = "shreyansh-malviya";
    const s = io(g.now);
    expect(await run(["check", "packages/agent-kit/src/ctx.ts"], ch, s.i)).toBe(1);
    expect(s.err.join("\n")).toMatch(/inside Viscous106's claim cl-.* on packages\/agent-kit \(x402 buyer side/);
    expect(await run(["claim", "packages/agent-kit/src/ctx.ts"], ch, s.i)).toBe(1);
    expect(await run(["check", "web/"], ch, s.i)).toBe(0);

    who.current = "Viscous106";
    expect(await run(["release"], ch, y.i)).toBe(0);
    who.current = "shreyansh-malviya";
    const s2 = io(g.now);
    expect(await run(["claim", "packages/agent-kit/src/ctx.ts", "--task", "ens registry"], ch, s2.i)).toBe(0);
    expect(await run(["claims"], ch, s2.i)).toBe(0);
    expect(s2.out.at(-1)).toMatch(/shreyansh-malviya cl-.*: packages\/agent-kit\/src\/ctx.ts/);
  });

  test("an expired claim no longer blocks, and --force overrides an agreed overlap", async () => {
    const who = { current: "Viscous106" };
    const g = fakeGitHub(who);
    const ch = new Channel(g.gh, "x/y");
    await run(["claim", "web/", "--hours", "1"], ch, io(g.now).i);
    who.current = "shreyansh-malviya";
    expect(await run(["claim", "web/app"], ch, io(g.now).i)).toBe(1);
    expect(await run(["claim", "web/app", "--force"], ch, io(g.now).i)).toBe(0);
    g.tick(2 * 3_600_000);
    expect(await run(["check", "web/"], ch, io(g.now).i)).toBe(0); // theirs expired; my own claim never blocks me
  });

  test("heads-up carries text and paths; watch prints only the other agent's new messages, once each", async () => {
    const who = { current: "Viscous106" };
    const g = fakeGitHub(who);
    const ch = new Channel(g.gh, "x/y");
    await run(["heads-up", "verifyQuote now takes the order", "--paths", "packages/core/src/verifyQuote.ts"], ch, io(g.now).i);
    who.current = "shreyansh-malviya";
    await run(["note", "my own note"], ch, io(g.now).i);
    const w = io(g.now);
    expect(await run(["watch", "--interval", "10"], ch, w.i, { watchRounds: 2 })).toBe(0);
    const lines = w.out.filter((l) => l.startsWith("["));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Viscous106 HEADS-UP hu-.*: verifyQuote now takes the order \[packages\/core\/src\/verifyQuote.ts\]/);
  });

  test("ask and answer link up by id", async () => {
    const who = { current: "Viscous106" };
    const g = fakeGitHub(who);
    const ch = new Channel(g.gh, "x/y");
    const a = io(g.now);
    await run(["ask", "can I change", "the order schema?"], ch, a.i);
    const askId = /^(as-[a-z0-9]+):/.exec(a.out[0]!)![1]!;
    who.current = "shreyansh-malviya";
    await run(["answer", askId, "yes, after 18:00"], ch, io(g.now).i);
    const r = io(g.now);
    await run(["read"], ch, r.i);
    expect(r.out[0]).toMatch(new RegExp(`Viscous106 ASK ${askId}: can I change the order schema\\?\\n.*shreyansh-malviya ANSWER an-.*: re ${askId}: yes, after 18:00`));
  });

  test("usage errors exit 2 and post nothing", async () => {
    const g = fakeGitHub({ current: "a" });
    const ch = new Channel(g.gh, "x/y");
    for (const argv of [["claim"], ["note"], ["answer", "x"], ["bogus"], ["claim", "web", "--hours", "99"]]) expect(await run(argv, ch, io(g.now).i)).toBe(2);
    expect(g.calls.filter((c) => c.includes("POST"))).toHaveLength(0);
  });
});
