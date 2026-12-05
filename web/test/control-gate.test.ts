// The access-code gate (PCBX_CONTROL_CODE): the control panel on a public site. With the code set, a signed session cookie replaces the
// localhost-only rule; without it, everything is as before (control-guard.test.ts). The code itself is never in the cookie, in a page or in a log,
// and the cookie cannot be forged from a guessed code: it is keyed by a server-only secret.
import { createHmac } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { authorize, codeMatches, controlCode, hasSession, makeSession, newCsrfToken, sessionSecret, SESSION_COOKIE } from "../lib/control/guard.ts";
import { clientKey, createUnlock } from "../lib/control/unlock.ts";
import { findLeaks, secretsFromEnvText } from "../lib/control/secrets.ts";
import { createControlService } from "../lib/control/service.ts";
import { DisabledNotice } from "../components/control/DisabledNotice.tsx";
import { fakeKit } from "./fixtures/fakeKit.ts";
import { T0 } from "./fixtures/jobs.ts";

const CODE = "judge-access-code-2026";
const SECRET = "s3cret-".repeat(5);
const ENV = { PCBX_WEB_CONTROLS: "1", PCBX_CONTROL_CODE: CODE, PCBX_SESSION_SECRET: SECRET };
const NOW = 1_800_000_000;
const CSRF = newCsrfToken();
const site = { host: "fabswarm-web.onrender.com" };
const good = () => makeSession(CODE, SECRET, NOW);
const cookie = (v: string) => ({ ...site, cookie: `${SESSION_COOKIE}=${v}` });
const mutating = { ...site, origin: "https://fabswarm-web.onrender.com", "sec-fetch-site": "same-origin" };
const withCookie = (v = good()) => ({ ...mutating, cookie: `other=1; ${SESSION_COOKIE}=${v}; theme=dark` });
const auth = (headers: Record<string, string>, over: Record<string, unknown> = {}) => authorize({ env: ENV, headers: new Headers(headers), mutating: false, nowSec: NOW, ...over });

describe("session cookie", () => {
  it("is expiry.hmac, valid for 8 hours, and never holds the code", () => {
    const t = good();
    expect(t).toMatch(/^\d+\.[0-9a-f]{64}$/);
    expect(t.startsWith(`${NOW + 8 * 3600}.`)).toBe(true);
    expect(t).not.toContain(CODE);
  });
  it("hasSession accepts only a cookie made with this server's secret, for this code, still unexpired", () => {
    expect(hasSession(`${SESSION_COOKIE}=${good()}`, CODE, SECRET, NOW)).toBe(true);
    expect(hasSession(`a=b; ${SESSION_COOKIE}=${good()}; c=d`, CODE, SECRET, NOW)).toBe(true);
    expect(hasSession(`${SESSION_COOKIE}=${good()}`, CODE, SECRET, NOW + 8 * 3600 - 1)).toBe(true);
    expect(hasSession(`${SESSION_COOKIE}=${good()}`, CODE, SECRET, NOW + 8 * 3600)).toBe(false); // expired on the server, whatever the browser keeps
  });
  it("a cookie forged from a guessed code alone (no server secret) is refused: the code cannot be tested offline", () => {
    const exp = NOW + 3600;
    const forgedFromCode = `${exp}.${createHmac("sha256", CODE).update("fabswarm-control-session-v1").digest("hex")}`;
    const forgedFromCodeAsMessage = `${exp}.${createHmac("sha256", "").update(`v1|${exp}|${CODE}`).digest("hex")}`;
    for (const f of [forgedFromCode, forgedFromCodeAsMessage]) expect(hasSession(`${SESSION_COOKIE}=${f}`, CODE, SECRET, NOW)).toBe(false);
  });
  it("a cookie of another secret or another code, a tampered expiry, and malformed values are refused", () => {
    expect(hasSession(`${SESSION_COOKIE}=${makeSession(CODE, "another-secret-another-secret", NOW)}`, CODE, SECRET, NOW)).toBe(false);
    expect(hasSession(`${SESSION_COOKIE}=${makeSession("another-code-entirely", SECRET, NOW)}`, CODE, SECRET, NOW)).toBe(false);
    const [exp, mac] = good().split(".");
    expect(hasSession(`${SESSION_COOKIE}=${Number(exp) + 99999}.${mac}`, CODE, SECRET, NOW)).toBe(false); // living longer than signed
    for (const bad of ["", "nodot", `.${mac}`, `${exp}.`, `abc.${mac}`, `${exp}.${mac}x`, `${exp}.${mac!.toUpperCase()}`]) expect(hasSession(`${SESSION_COOKIE}=${bad}`, CODE, SECRET, NOW), bad).toBe(false);
  });
  it("cookie parsing is exact: a longer name, ours inside another value, no header, an empty code", () => {
    expect(hasSession(`x${SESSION_COOKIE}=${good()}`, CODE, SECRET, NOW)).toBe(false);
    expect(hasSession(`other=${SESSION_COOKIE}=${good()}`, CODE, SECRET, NOW)).toBe(false);
    expect(hasSession(null, CODE, SECRET, NOW)).toBe(false);
    expect(hasSession("", CODE, SECRET, NOW)).toBe(false);
    expect(hasSession(`${SESSION_COOKIE}=${makeSession("", SECRET, NOW)}`, "", SECRET, NOW)).toBe(false);
  });
});

describe("sessionSecret and controlCode", () => {
  it("uses PCBX_SESSION_SECRET when it is long enough, else one random secret per process (the same on every call)", () => {
    expect(sessionSecret({ PCBX_SESSION_SECRET: SECRET })).toBe(SECRET);
    const a = sessionSecret({});
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(sessionSecret({ PCBX_SESSION_SECRET: "short" })).toBe(a); // too short to trust: ignored
    expect(sessionSecret({})).toBe(a);
  });
  it("trims the code (a pasted trailing space must not make every entry wrong)", () => {
    expect(controlCode({ PCBX_CONTROL_CODE: `  ${CODE}\n` })).toBe(CODE);
    expect(controlCode({})).toBe("");
  });
});

describe("codeMatches", () => {
  it("is exact, and false for anything that is not the code", () => {
    expect(codeMatches(CODE, CODE)).toBe(true);
    for (const bad of ["", " ", CODE + " ", CODE.toUpperCase(), CODE.slice(1), undefined, null, 5, {}]) expect(codeMatches(bad, CODE)).toBe(false);
    expect(codeMatches("", "")).toBe(false);
  });
});

describe("authorize with PCBX_CONTROL_CODE", () => {
  it("a page request without the session is LOCKED, from any host (no localhost rule in this mode)", () => {
    expect(auth(site)).toMatchObject({ code: "LOCKED" });
    expect(auth({ ...site, "x-forwarded-for": "203.0.113.9" })).toMatchObject({ code: "LOCKED" });
  });
  it("a wrong, forged or expired cookie is LOCKED too", () => {
    expect(auth(cookie("deadbeef"))).toMatchObject({ code: "LOCKED" });
    expect(auth(cookie(good()), { nowSec: NOW + 9 * 3600 })).toMatchObject({ code: "LOCKED" });
  });
  it("the right cookie reads the page from any host", () => {
    expect(auth(cookie(good()))).toBeNull();
  });
  it("a mutation still needs same origin and the page's token, as well as the session", () => {
    const ok = { mutating: true, csrf: CSRF, expectedCsrf: CSRF };
    expect(auth(withCookie(), ok)).toBeNull();
    expect(auth(withCookie(), { ...ok, csrf: "nope" })).toMatchObject({ code: "BAD_TOKEN" });
    expect(auth({ ...withCookie(), origin: "https://evil.example" }, ok)).toMatchObject({ code: "CROSS_ORIGIN" });
    expect(auth(mutating, ok)).toMatchObject({ code: "LOCKED" });
  });
  it("the flag is still required: the code alone turns nothing on", () => {
    expect(authorize({ env: { PCBX_CONTROL_CODE: CODE, PCBX_SESSION_SECRET: SECRET }, headers: new Headers(cookie(good())), mutating: false, nowSec: NOW })).toMatchObject({ code: "DISABLED" });
  });
  it("a code shorter than 12 characters keeps the panel off, even with a cookie made for it, and says why", () => {
    const short = { PCBX_WEB_CONTROLS: "1", PCBX_CONTROL_CODE: "elevenchars", PCBX_SESSION_SECRET: SECRET };
    const d = authorize({ env: short, headers: new Headers(cookie(makeSession("elevenchars", SECRET, NOW))), mutating: false, nowSec: NOW });
    expect(d).toMatchObject({ code: "DISABLED" });
    expect(d!.message).toMatch(/at least 12/);
  });
  it("without a code nothing changes locally: the localhost rule stands", () => {
    expect(authorize({ env: { PCBX_WEB_CONTROLS: "1" }, headers: new Headers(site), mutating: false })).toMatchObject({ code: "NOT_LOCAL" });
    expect(authorize({ env: { PCBX_WEB_CONTROLS: "1" }, headers: new Headers({ host: "localhost:3000" }), mutating: false })).toBeNull();
  });
  it("on a public host (Render sets RENDER) the flag without an access code is refused outright, not left to the localhost heuristic", () => {
    const d = authorize({ env: { PCBX_WEB_CONTROLS: "1", RENDER: "true" }, headers: new Headers({ host: "localhost:3000" }), mutating: false });
    expect(d).toMatchObject({ code: "DISABLED" });
    expect(d!.message).toMatch(/PCBX_CONTROL_CODE/);
  });
});

describe("createUnlock", () => {
  const a = (u: ReturnType<typeof createUnlock>, given: unknown, now: number, client = "1.1.1.1") => u.attempt(given, CODE, SECRET, now, client);
  it("a right code gives a session value that hasSession accepts, with a lifetime of 8 hours", () => {
    const r = a(createUnlock(), CODE, NOW * 1000);
    expect(r).toMatchObject({ ok: true, maxAgeSec: 8 * 3600 });
    expect(hasSession(`${SESSION_COOKIE}=${(r as { token: string }).token}`, CODE, SECRET, NOW)).toBe(true);
  });
  it("a wrong code says so without echoing it", () => {
    const r = a(createUnlock(), "guess-guess", 1000);
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).not.toContain("guess-guess");
    expect(JSON.stringify(r)).not.toContain(CODE);
  });
  it("one client's 8 wrong codes lock that client out (even with the right code) but not another client, until the window has passed", () => {
    const u = createUnlock();
    for (let i = 0; i < 8; i++) expect(a(u, `wrong-${i}`, 1000 + i, "6.6.6.6")).toMatchObject({ ok: false });
    const locked = a(u, CODE, 2000, "6.6.6.6");
    expect(locked).toMatchObject({ ok: false });
    expect((locked as { message: string }).message).toMatch(/too many/i);
    expect(a(u, CODE, 2000, "9.9.9.9")).toMatchObject({ ok: true }); // a judge elsewhere is not locked out by the attacker
    expect(a(u, CODE, 1000 + 10 * 60_000 + 8, "6.6.6.6")).toMatchObject({ ok: true });
  });
  it("failures older than the window do not count", () => {
    const u = createUnlock();
    for (let i = 0; i < 7; i++) a(u, "wrong-code", i);
    expect(a(u, CODE, 11 * 60_000)).toMatchObject({ ok: true });
  });
  it("a site-wide ceiling still stops a flood from many addresses, and the table of addresses stays bounded", () => {
    const u = createUnlock({ maxGlobal: 50, maxClients: 20 });
    for (let i = 0; i < 50; i++) a(u, "wrong", 1000, `10.0.0.${i}`);
    expect(a(u, CODE, 1001, "8.8.8.8")).toMatchObject({ ok: false });
    expect(a(u, CODE, 1000 + 10 * 60_000 + 1, "8.8.8.8")).toMatchObject({ ok: true });
  });
});

describe("clientKey", () => {
  it("is the address the proxy saw (the last x-forwarded-for entry), never the part a client can write", () => {
    expect(clientKey(new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }))).toBe("203.0.113.7");
    expect(clientKey(new Headers({ "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
  });
  it("falls back to x-real-ip, then to one shared bucket", () => {
    expect(clientKey(new Headers({ "x-real-ip": "198.51.100.4" }))).toBe("198.51.100.4");
    expect(clientKey(new Headers())).toBe("unknown");
  });
});

describe("the service in public mode", () => {
  const post = { preset: "sensor-led", bountyHbar: "1", windowMinutes: "1" };
  const setup = (nowSec = T0) => {
    const kit = fakeKit();
    let now = nowSec;
    const service = createControlService({ env: ENV, csrfToken: CSRF, kit: () => kit, secrets: [], now: () => now, sleep: async () => {} });
    return { kit, service, setNow: (n: number) => void (now = n) };
  };
  const req = () => ({ headers: new Headers(withCookie(makeSession(CODE, SECRET, Math.floor(Date.now() / 1000)))), csrf: CSRF });

  it("posts a job for a visitor with the session", async () => {
    const { service, kit } = setup();
    const r = await service.handle(req(), { type: "postJob", fields: post });
    expect(r.ok).toBe(true);
    expect(kit.calls.some((c) => c.startsWith("postJob"))).toBe(true);
  });
  it("refuses a visitor without the session before the kit is touched", async () => {
    const { service, kit } = setup();
    const r = await service.handle({ headers: new Headers(mutating), csrf: CSRF }, { type: "postJob", fields: post });
    expect(r).toMatchObject({ ok: false, code: "LOCKED" });
    expect(kit.calls).toEqual([]);
  });
  it.each([
    [{ type: "autopilotStart", fields: post } as const],
    [{ type: "quotes", jobId: "1" } as const],
    [{ type: "pay", jobId: "1", manufacturer: "mill.fabswarm.eth" } as const],
  ])("refuses %j on the public site with a plain reason, and never calls the kit", async (action) => {
    const { service, kit } = setup();
    const r = await service.handle(req(), action);
    expect(r).toMatchObject({ ok: false, code: "PUBLIC_SITE" });
    expect(kit.calls).toEqual([]);
  });
  it("finalize and refund stay available", async () => {
    const { service } = setup();
    expect(((await service.handle(req(), { type: "finalize", jobId: "1" })) as { code?: string }).code).not.toBe("PUBLIC_SITE");
    expect(((await service.handle(req(), { type: "refund", jobId: "1" })) as { code?: string }).code).not.toBe("PUBLIC_SITE");
  });
  it("refuses a bounty under 0.1 HBAR (a 1-tinybar job would cost the demo wallet a fee and the agents a pipeline), without touching the kit", async () => {
    const { service, kit } = setup();
    const r = await service.handle(req(), { type: "postJob", fields: { ...post, bountyHbar: "0.00000001" } });
    expect(r).toMatchObject({ ok: false, code: "BOUNTY_TOO_SMALL" });
    expect(kit.calls.filter((c) => c.startsWith("postJob"))).toEqual([]);
    expect((await service.handle(req(), { type: "postJob", fields: { ...post, bountyHbar: "0.1" } })).ok).toBe(true);
  });
  it("allows 12 posts an hour and refuses the 13th until an hour has passed", async () => {
    const { service, kit, setNow } = setup(T0);
    for (let i = 0; i < 12; i++) expect((await service.handle(req(), { type: "postJob", fields: post })).ok, `post ${i}`).toBe(true);
    const r = await service.handle(req(), { type: "postJob", fields: post });
    expect(r).toMatchObject({ ok: false, code: "TOO_MANY_POSTS" });
    expect(kit.calls.filter((c) => c.startsWith("postJob"))).toHaveLength(12);
    setNow(T0 + 3601);
    expect((await service.handle(req(), { type: "postJob", fields: post })).ok).toBe(true);
  });
});

describe("secrets", () => {
  it("the access code, the session secret, the write token and the API token are redacted wherever a secret would be", () => {
    const env = ["PCBX_CONTROL_CODE=judge-access-code-2026", "PCBX_SESSION_SECRET=session-secret-session-secret", "PCBX_API_TOKEN=api-token-api-token-1234", "PCBX_WRITE_TOKEN=write-token-write-token-1"].join("\n");
    const s = secretsFromEnvText(env);
    expect(s).toEqual(expect.arrayContaining(["judge-access-code-2026", "session-secret-session-secret", "api-token-api-token-1234", "write-token-write-token-1"]));
    expect(findLeaks("the code was judge-access-code-2026 ok", s)).toHaveLength(1);
  });
});

describe("the locked page", () => {
  it("shows an access-code form (a password field named code), not how to start the demo", () => {
    const html = renderToStaticMarkup(createElement(DisabledNotice, { reason: "LOCKED", unlockAction: async () => ({ ok: true as const, message: "" }) }));
    expect(html).toMatch(/<input[^>]*type="password"[^>]*name="code"|<input[^>]*name="code"[^>]*type="password"/);
    expect(html).not.toMatch(/make demo/);
    expect(html).not.toContain(CODE);
  });
  it("without the form's action it still renders, as a plain notice", () => {
    expect(() => renderToStaticMarkup(createElement(DisabledNotice, { reason: "LOCKED" }))).not.toThrow();
  });
  it("a misconfigured code shows the real reason instead of the how-to-start-the-demo text", () => {
    const html = renderToStaticMarkup(createElement(DisabledNotice, { reason: "DISABLED", message: "PCBX_CONTROL_CODE must be at least 12 characters; the control panel stays off until it is." }));
    expect(html).toContain("at least 12 characters");
    expect(html).not.toMatch(/make demo/);
  });
});
