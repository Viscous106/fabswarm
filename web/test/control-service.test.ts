import { BudgetError } from "@pcbx/agent-kit";
import { generatePrivateKey } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { newCsrfToken } from "../lib/control/guard.ts";
import { findLeaks, secretsFromEnvText } from "../lib/control/secrets.ts";
import { createControlService, type Kit, type Req } from "../lib/control/service.ts";
import { FULL_JOB, T0 } from "./fixtures/jobs.ts";
import { fakeKit } from "./fixtures/fakeKit.ts";

const KEY = generatePrivateKey();
const TOKEN_ENV = "f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a59687";
const ENV_TEXT = `PCBX_KEY_CLIENT=${KEY}\nPCBX_KEY_D1=${generatePrivateKey()}\nPCBX_OPERATOR_TOKEN=${TOKEN_ENV}\n`;
const secrets = secretsFromEnvText(ENV_TEXT);
const CSRF = newCsrfToken();
const sameOrigin = { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" };
const req = (over: Record<string, string> = {}, csrf: string | undefined = CSRF): Req => ({ headers: new Headers({ ...sameOrigin, ...over }), csrf });

function setup(kit: Kit & { calls: string[] } = fakeKit(), env: Record<string, string | undefined> = { PCBX_WEB_CONTROLS: "1" }, nowSec = T0) {
  let now = nowSec;
  const service = createControlService({
    env, csrfToken: CSRF, kit: () => kit, secrets, now: () => now, sleep: async (ms) => void (now += Math.ceil(ms / 1000)),
  });
  return { service, kit, setNow: (n: number) => void (now = n) };
}
const post = { preset: "sensor-led", bountyHbar: "1", windowMinutes: "1" };

describe("every action is guarded: a refused request never reaches the kit", () => {
  const actions = [
    { type: "postJob", fields: post },
    { type: "finalize", jobId: "7" },
    { type: "refund", jobId: "7" },
    { type: "quotes", jobId: "7" },
    { type: "pay", jobId: "7", manufacturer: "mill.pcbx.eth" },
    { type: "autopilotStart", fields: post },
    { type: "autopilotStop" },
  ] as const;

  const cases: [string, Record<string, string | undefined>, Req][] = [
    ["controls are off", {}, req()],
    ["the flag is not exactly 1", { PCBX_WEB_CONTROLS: "true" }, req()],
    ["the Host is not local", { PCBX_WEB_CONTROLS: "1" }, req({ host: "evil.example:3000", origin: "http://evil.example:3000" })],
    ["the client is not local", { PCBX_WEB_CONTROLS: "1" }, req({ "x-forwarded-for": "203.0.113.5" })],
    ["the POST is cross-origin", { PCBX_WEB_CONTROLS: "1" }, req({ origin: "http://evil.example" })],
    ["the browser says cross-site", { PCBX_WEB_CONTROLS: "1" }, req({ "sec-fetch-site": "cross-site" })],
    ["there is no CSRF token", { PCBX_WEB_CONTROLS: "1" }, req({}, null as unknown as string)],
    ["the CSRF token is wrong", { PCBX_WEB_CONTROLS: "1" }, req({}, "0".repeat(64))],
  ];
  for (const [why, env, r] of cases) {
    it(`refuses all of them when ${why}`, async () => {
      const kit = fakeKit();
      const { service } = setup(kit, env);
      for (const a of actions) {
        const res = await service.handle(r, a);
        expect(res.ok, `${a.type}: ${why}`).toBe(false);
      }
      expect(kit.calls).toEqual([]);
      expect(service.log()).toEqual([]);
    });
  }

  it("says which rule refused (so the owner can fix it)", async () => {
    const { service } = setup(fakeKit(), {});
    expect(await service.handle(req(), { type: "autopilotStop" })).toMatchObject({ ok: false, code: "DISABLED", message: expect.stringContaining("PCBX_WEB_CONTROLS=1") });
    const b = setup();
    expect(await b.service.handle(req({ origin: "http://evil.example" }), { type: "autopilotStop" })).toMatchObject({ ok: false, code: "CROSS_ORIGIN" });
  });

  it("read access (the page itself) is gated by the flag and the host, but needs no token", () => {
    const { service } = setup();
    expect(service.authorizeRead(new Headers({ host: "localhost:3000" }))).toBeNull();
    expect(service.authorizeRead(new Headers({ host: "evil.example" }))?.code).toBe("NOT_LOCAL");
    expect(setup(fakeKit(), {}).service.authorizeRead(new Headers({ host: "localhost:3000" }))?.code).toBe("DISABLED");
  });
});

describe("postJob", () => {
  it("builds the preset's draft with the registry's library, and uses the window length for all three windows", async () => {
    const { service, kit } = setup();
    const r = await service.handle(req(), { type: "postJob", fields: { ...post, bountyHbar: "2.5", windowMinutes: "3" } });
    expect(r).toMatchObject({ ok: true, jobId: 7 });
    expect(kit.calls).toEqual(["postJob:Sensor breakout with status LED:250000000:3"]);
    expect(service.log()[0]).toMatchObject({ action: "Posted job", jobId: 7, ok: true, refs: [{ label: "ledger tx", value: "L-1" }] });
  });

  it("returns field errors and does not call the kit when the form is invalid", async () => {
    const { service, kit } = setup();
    const r = await service.handle(req(), { type: "postJob", fields: { ...post, bountyHbar: "9", windowMinutes: "1.5" } });
    expect(r).toMatchObject({ ok: false, code: "INVALID", errors: { bountyHbar: expect.stringMatching(/limit/), windowMinutes: expect.stringMatching(/whole/) } });
    expect(kit.calls).toEqual([]);
  });

  it("shows the kit's budget refusal word for word, with its reason", async () => {
    const msg = "Budget refused a bounty: 3 HBAR would take today's spending (9 HBAR) over the daily limit (10 HBAR). Do not pay. Stop and ask the human.";
    const { service } = setup(fakeKit({ async postJob() { throw new BudgetError("PER_DAY", msg); } }));
    const r = await service.handle(req(), { type: "postJob", fields: post });
    expect(r).toMatchObject({ ok: false, code: "BUDGET_PER_DAY", message: msg });
    expect(service.log()[0]).toMatchObject({ ok: false, message: msg });
  });
});

describe("finalize: only when the score window has closed", () => {
  it("is refused, without calling the board, while the window is open", async () => {
    const { service, kit } = setup(fakeKit(), undefined, T0 + 100);
    const r = await service.handle(req(), { type: "finalize", jobId: "7" });
    expect(r).toMatchObject({ ok: false, code: "TOO_EARLY", message: expect.stringMatching(/closes in 1:20/) });
    expect(kit.calls).toEqual(["getJob"]);
  });

  it("calls the board as the client once the window has closed", async () => {
    const job = { ...FULL_JOB, jobId: 7, state: "Scoring" as const, scoreDl: T0 + 180, winner: null, prints: [] };
    const { service, kit } = setup(fakeKit({}, job), undefined, T0 + 181);
    const r = await service.handle(req(), { type: "finalize", jobId: "7" });
    expect(r).toMatchObject({ ok: true, jobId: 7 });
    expect(kit.calls).toEqual(["getJob", "finalize:7"]);
    expect(service.log()[0]).toMatchObject({ action: "Finalized job", refs: [{ label: "event", value: "E-9" }] });
  });

  it("with no passing board, says refund instead of calling finalize", async () => {
    const job = { ...FULL_JOB, jobId: 7, state: "Scoring" as const, scoreDl: T0 + 180, winner: null, scores: [{ ...FULL_JOB.scores[0]!, pass: false }], prints: [] };
    const { service, kit } = setup(fakeKit({}, job), undefined, T0 + 181);
    const r = await service.handle(req(), { type: "finalize", jobId: "7" });
    expect(r).toMatchObject({ ok: false, code: "NO_WINNER", message: expect.stringMatching(/refund/i) });
    expect(kit.calls).toEqual(["getJob"]);
    const f = await service.handle(req(), { type: "refund", jobId: "7" });
    expect(f).toMatchObject({ ok: true });
    expect(kit.calls).toEqual(["getJob", "getJob", "refund:7"]);
  });

  it("rejects a job id that is not a positive integer", async () => {
    const { service, kit } = setup();
    for (const jobId of ["", "0", "-1", "1.5", "abc", "1e3"]) expect(await service.handle(req(), { type: "finalize", jobId })).toMatchObject({ ok: false, code: "INVALID" });
    expect(kit.calls).toEqual([]);
  });
});

describe("quotes and pay", () => {
  it("get quotes reports each manufacturer, including the refusal", async () => {
    const { service } = setup();
    const r = await service.handle(req(), { type: "quotes", jobId: "7" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.lines).toEqual([
      "sim.pcbx.eth quoted 0.54348 HBAR, its rate card says 0.3882: REFUSED (AMOUNT)",
      "mill.pcbx.eth quoted 0.6764 HBAR, its rate card says 0.6764: verified",
    ]);
    expect(service.log()[0]).toMatchObject({ action: "Asked for quotes", jobId: 7 });
  });

  it("pay calls payAndPrint (which re-verifies) and logs the payment reference", async () => {
    const { service, kit } = setup();
    const r = await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "mill.pcbx.eth" });
    expect(r).toMatchObject({ ok: true, jobId: 7 });
    expect(kit.calls).toEqual(["pay:7:mill.pcbx.eth"]);
    expect(service.log()[0]).toMatchObject({ action: "Paid mill.pcbx.eth", refs: [{ label: "payment", value: "L-42" }] });
  });

  it("an unverified quote refused by the kit is shown word for word, and nothing is retried or worked around", async () => {
    const msg = "sim.pcbx.eth: quote for job 7 does not verify (AMOUNT) (quoted 54348000, recomputed from its own published rate card: 38820000). Nothing was paid.";
    const { service, kit } = setup(fakeKit({ async payAndPrint() { throw new Error(msg); } }));
    const r = await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "sim.pcbx.eth" });
    expect(r).toMatchObject({ ok: false, message: msg });
    expect(kit.calls).toEqual([]);
  });

  it("a budget refusal on pay is shown word for word", async () => {
    const msg = "Budget refused the print of job 7: ... Do not pay. Stop and ask the human.";
    const { service } = setup(fakeKit({ async payAndPrint() { throw new BudgetError("ALREADY_PAID", msg); } }));
    expect(await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "mill.pcbx.eth" })).toMatchObject({ ok: false, code: "BUDGET_ALREADY_PAID", message: msg });
  });

  it("requires a manufacturer name", async () => {
    const { service, kit } = setup();
    expect(await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "" })).toMatchObject({ ok: false, code: "INVALID" });
    expect(kit.calls).toEqual([]);
  });
});

describe("the action log", () => {
  it("lists the newest first, caps its length, and keeps failures too", async () => {
    const { service } = setup(fakeKit({ async payAndPrint() { throw new Error("nope"); } }));
    for (let i = 0; i < 40; i++) await service.handle(req(), { type: "quotes", jobId: "7" });
    await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "x" });
    const log = service.log();
    expect(log.length).toBeLessThanOrEqual(30);
    expect(log[0]).toMatchObject({ ok: false });
    expect(log[1]).toMatchObject({ action: "Asked for quotes" });
    expect(log[0]!.id).toBeGreaterThan(log[1]!.id);
  });
});

describe("secrets never leave the server", () => {
  it("a kit error that contains the client key is redacted in the result and in the log", async () => {
    const leaky = fakeKit({ async postJob() { throw new Error(`signing failed for key ${KEY} (token ${TOKEN_ENV})`); } });
    const { service } = setup(leaky);
    const r = await service.handle(req(), { type: "postJob", fields: post });
    expect(findLeaks(JSON.stringify(r), secrets)).toEqual([]);
    expect(findLeaks(JSON.stringify(service.log()), secrets)).toEqual([]);
    expect(r.ok).toBe(false);
  });

  it("a stack trace never reaches the result", async () => {
    const boom = new Error("boom");
    boom.stack = "Error: boom\n    at secretFunction (/home/viscous/project/lib/x.ts:10:5)";
    const { service } = setup(fakeKit({ async getQuotes() { throw boom; } }));
    const r = await service.handle(req(), { type: "quotes", jobId: "7" });
    expect(JSON.stringify(r)).not.toContain("secretFunction");
    expect(JSON.stringify(r)).not.toContain("/home/viscous");
  });

  it("every result, the log, the autopilot state and the snapshot, across a whole cycle, are free of every secret in the env file", async () => {
    const { service } = setup();
    const out: unknown[] = [];
    out.push(await service.handle(req(), { type: "postJob", fields: post }));
    out.push(await service.handle(req(), { type: "postJob", fields: { ...post, bountyHbar: "99" } }));
    out.push(await service.handle(req(), { type: "finalize", jobId: "7" }));
    out.push(await service.handle(req(), { type: "quotes", jobId: "7" }));
    out.push(await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "mill.pcbx.eth" }));
    out.push(await service.handle(req({ origin: "http://evil.example" }), { type: "quotes", jobId: "7" }));
    out.push(service.log(), service.autopilot(), await service.snapshot());
    expect(findLeaks(JSON.stringify(out), secrets)).toEqual([]);
    expect(findLeaks(JSON.stringify(out), [KEY.slice(2, 22)])).toEqual([]); // not even a fragment
  });

  it("the server-rendered controls carry the CSRF token and nothing secret", async () => {
    const { PostJobForm } = await import("../components/control/PostJobForm.tsx");
    const { ActionForm } = await import("../components/control/ActionForm.tsx");
    const { PRESETS } = await import("../lib/control/presets.ts");
    const { ORDER_CHOICES } = await import("../lib/control/orderChoices.ts");
    const { service } = setup();
    const snap = await service.snapshot();
    if (snap.error !== null) throw new Error("snapshot failed");
    const noop = async () => ({ ok: true as const, message: "" });
    const html =
      renderToStaticMarkup(createElement(PostJobForm, { csrf: service.csrfToken(), presets: PRESETS, policy: snap.policy, action: noop, title: "Post a job", choices: ORDER_CHOICES })) +
      renderToStaticMarkup(createElement(ActionForm, { csrf: service.csrfToken(), action: noop, fields: { jobId: "7" }, label: "Finalize" }));
    expect(html).toContain(CSRF);
    expect(findLeaks(html, secrets)).toEqual([]);
  });
});

describe("autopilot through the service", () => {
  it("starts one run, refuses a second while it runs, and exposes its steps", async () => {
    const job = { ...FULL_JOB, jobId: 7, state: "Scoring" as const, scoreDl: T0 + 180, winner: null, prints: [] };
    const { service } = setup(fakeKit({}, job));
    const first = await service.handle(req(), { type: "autopilotStart", fields: post });
    expect(first).toMatchObject({ ok: true });
    const second = await service.handle(req(), { type: "autopilotStart", fields: post });
    expect(second).toMatchObject({ ok: false, code: "BUSY" });
    await service.autopilotDone();
    expect(service.autopilot()?.status).toMatch(/done|stopped|failed/);
    expect(service.autopilot()?.steps.length).toBeGreaterThan(1);
  });

  it("validates the form like the manual post, before starting anything", async () => {
    const { service, kit } = setup();
    expect(await service.handle(req(), { type: "autopilotStart", fields: { ...post, bountyHbar: "0" } })).toMatchObject({ ok: false, code: "INVALID" });
    expect(kit.calls).toEqual([]);
    expect(service.autopilot()).toBeNull();
  });
});
