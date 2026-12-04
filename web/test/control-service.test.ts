import { BudgetError } from "@fabswarm/agent-kit";
import { RemoteError, type JobView } from "@fabswarm/core";
import { ChainConfigError } from "@fabswarm/adapter-evm";
import { generatePrivateKey } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { newCsrfToken } from "../lib/control/guard.ts";
import { deferredKit } from "../lib/control/kit.ts";
import { findLeaks, secretsFromEnvText } from "../lib/control/secrets.ts";
import { createControlService, type Kit, type Req } from "../lib/control/service.ts";
import { FULL_JOB, T0 } from "./fixtures/jobs.ts";
import { fakeKit } from "./fixtures/fakeKit.ts";

const KEY = generatePrivateKey();
const TOKEN_ENV = "f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a59687";
const RPC_URL = "https://rpc.example/v2/SECRETKEY";
const ENV_TEXT = `PCBX_KEY_CLIENT=${KEY}\nPCBX_KEY_D1=${generatePrivateKey()}\nPCBX_OPERATOR_TOKEN=${TOKEN_ENV}\nPCBX_CHAIN_RPC_URL=${RPC_URL}\n`;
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
    { type: "pay", jobId: "7", manufacturer: "mill.fabswarm.eth" },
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
      "sim.fabswarm.eth quoted 0.54348 HBAR, its rate card says 0.3882: REFUSED (AMOUNT)",
      "mill.fabswarm.eth quoted 0.6764 HBAR, its rate card says 0.6764: verified",
    ]);
    expect(service.log()[0]).toMatchObject({ action: "Asked for quotes", jobId: 7 });
  });

  it("pay calls payAndPrint (which re-verifies) and logs the payment reference", async () => {
    const { service, kit } = setup();
    const r = await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "mill.fabswarm.eth" });
    expect(r).toMatchObject({ ok: true, jobId: 7 });
    expect(kit.calls).toEqual(["pay:7:mill.fabswarm.eth"]);
    expect(service.log()[0]).toMatchObject({ action: "Paid mill.fabswarm.eth", refs: [{ label: "payment", value: "L-42" }] });
  });

  it("an unverified quote refused by the kit is shown word for word, and nothing is retried or worked around", async () => {
    const msg = "sim.fabswarm.eth: quote for job 7 does not verify (AMOUNT) (quoted 54348000, recomputed from its own published rate card: 38820000). Nothing was paid.";
    const { service, kit } = setup(fakeKit({ async payAndPrint() { throw new Error(msg); } }));
    const r = await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "sim.fabswarm.eth" });
    expect(r).toMatchObject({ ok: false, message: msg });
    expect(kit.calls).toEqual([]);
  });

  it("a budget refusal on pay is shown word for word", async () => {
    const msg = "Budget refused the print of job 7: ... Do not pay. Stop and ask the human.";
    const { service } = setup(fakeKit({ async payAndPrint() { throw new BudgetError("ALREADY_PAID", msg); } }));
    expect(await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "mill.fabswarm.eth" })).toMatchObject({ ok: false, code: "BUDGET_ALREADY_PAID", message: msg });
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
    out.push(await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "mill.fabswarm.eth" }));
    out.push(await service.handle(req({ origin: "http://evil.example" }), { type: "quotes", jobId: "7" }));
    out.push(service.log(), service.autopilot(), await service.snapshot());
    expect(findLeaks(JSON.stringify(out), secrets)).toEqual([]);
    expect(findLeaks(JSON.stringify(out), [KEY.slice(2, 22)])).toEqual([]); // not even a fragment
  });

  it("a keyed RPC URL in the environment never appears in a result, the log, the autopilot state, the snapshot or the HTML, even when the node's error quotes it", async () => {
    expect(secrets).toContain(RPC_URL);
    const quoting = (what: string) => new Error(`${what}: fetch failed for ${RPC_URL} (GET /v2/SECRETKEY)`);
    const job = { ...FULL_JOB, jobId: 7, state: "Scoring" as const, scoreDl: T0 + 180, winner: null, scores: [{ ...FULL_JOB.scores[0]!, pass: false }], prints: [] };
    const kit = fakeKit({
      async postJob() { throw quoting("post"); },
      async getQuotes() { throw quoting("quotes"); },
      async payAndPrint() { throw quoting("pay"); },
      async refund() { throw quoting("refund"); },
    }, job);
    const { service } = setup(kit, undefined, T0 + 181);
    const out: unknown[] = [];
    out.push(await service.handle(req(), { type: "postJob", fields: post }));
    out.push(await service.handle(req(), { type: "quotes", jobId: "7" }));
    out.push(await service.handle(req(), { type: "pay", jobId: "7", manufacturer: "mill.fabswarm.eth" }));
    out.push(await service.handle(req(), { type: "refund", jobId: "7" }));
    out.push(await service.handle(req(), { type: "autopilotStart", fields: post }));
    await service.autopilotDone();
    out.push(service.log(), service.autopilot(), await service.snapshot());
    // a kit that cannot even be built, and says why with the URL in it
    const broken = createControlService({
      env: { PCBX_WEB_CONTROLS: "1" }, csrfToken: CSRF, secrets, now: () => T0, sleep: async () => {},
      kit: () => deferredKit("0x00000000000000000000000000000000000000c1", async () => { throw quoting("build"); }),
    });
    out.push(await broken.snapshot(), await broken.handle(req(), { type: "quotes", jobId: "7" }));
    const { ActionForm } = await import("../components/control/ActionForm.tsx");
    const noop = async () => ({ ok: false as const, code: "ERROR", message: "x" });
    out.push(renderToStaticMarkup(createElement(ActionForm, { csrf: service.csrfToken(), action: noop, fields: { jobId: "7" }, label: "Finalize" })));
    const text = JSON.stringify(out);
    expect(text).toMatch(/redacted/); // the errors did reach the redaction, so this is not a vacuous scan
    expect(findLeaks(text, secrets)).toEqual([]);
    for (const needle of [RPC_URL, "SECRETKEY", "rpc.example/v2"]) expect(text.toLowerCase()).not.toContain(needle.toLowerCase());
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


describe("finalize on a chain: a host clock slightly ahead of consensus gives TOO_EARLY, so it waits and retries", () => {
  const closed = { ...FULL_JOB, jobId: 7, state: "Scoring" as const, scoreDl: T0 + 180, winner: null, prints: [] };
  const tooEarly = () => new RemoteError("TOO_EARLY", 409);
  // a kit whose finalize throws `fail` the first `times` calls
  function flaky(times: number, fail: () => Error = tooEarly, job: JobView = closed) {
    let n = 0;
    return fakeKit({
      async finalize(jobId) {
        n++;
        kitCalls.push(`finalize:${jobId}`);
        if (n <= times) throw fail();
        return { winner: "0x00000000000000000000000000000000000000d3", txRef: "E-9" };
      },
    }, job);
  }
  const kitCalls: string[] = [];
  const finalizes = () => kitCalls.filter((c) => c.startsWith("finalize")).length;
  const reset = () => void (kitCalls.length = 0);

  it("retries TOO_EARLY about a block second apart and then succeeds, saying it waited for the chain's clock", async () => {
    reset();
    const sleeps: number[] = [];
    let now = T0 + 181;
    const service = createControlService({
      env: { PCBX_WEB_CONTROLS: "1" }, csrfToken: CSRF, kit: () => flaky(2), secrets, now: () => now, sleep: async (ms) => (sleeps.push(ms), void (now += Math.ceil(ms / 1000))),
    });
    const r = await service.handle(req(), { type: "finalize", jobId: "7" });
    expect(r).toMatchObject({ ok: true, jobId: 7, message: expect.stringMatching(/after waiting 2 s for the chain's clock/i) });
    expect(finalizes()).toBe(3);
    expect(sleeps).toEqual([1000, 1000]);
    const actions = service.log().map((e) => e.action);
    expect(actions).toContain("Waiting for the chain's clock");
    expect(actions[0]).toBe("Finalized job");
  });

  it("is bounded: a chain whose clock never catches up surfaces TOO_EARLY with a message that is about the clock", async () => {
    reset();
    const { service } = setup(flaky(1000), undefined, T0 + 181);
    const r = await service.handle(req(), { type: "finalize", jobId: "7" });
    expect(r).toMatchObject({ ok: false, code: "TOO_EARLY", message: expect.stringMatching(/chain's clock/i) });
    expect(finalizes()).toBeGreaterThan(1);
    expect(finalizes()).toBeLessThanOrEqual(6);
    expect(service.log()[0]).toMatchObject({ ok: false });
  });

  it("only TOO_EARLY is retried: SETTLED, other codes and plain errors surface at once", async () => {
    for (const fail of [() => new RemoteError("SETTLED", 409), () => new RemoteError("NO_PASS", 409), () => new Error("TOO_EARLY in the text only")]) {
      reset();
      const { service } = setup(flaky(1000, fail), undefined, T0 + 181);
      const r = await service.handle(req(), { type: "finalize", jobId: "7" });
      expect(r.ok).toBe(false);
      expect(finalizes()).toBe(1);
    }
  });

  it("a first-try success does not sleep or log a wait", async () => {
    reset();
    const sleeps: number[] = [];
    let now = T0 + 181;
    const service = createControlService({
      env: { PCBX_WEB_CONTROLS: "1" }, csrfToken: CSRF, kit: () => flaky(0), secrets, now: () => now, sleep: async (ms) => void (sleeps.push(ms), (now += 1)),
    });
    const r = await service.handle(req(), { type: "finalize", jobId: "7" });
    expect(r).toMatchObject({ ok: true, message: expect.not.stringMatching(/chain's clock/i) });
    expect(sleeps).toEqual([]);
    expect(service.log().map((e) => e.action)).not.toContain("Waiting for the chain's clock");
  });

  it("the autopilot's finalize goes through the same retry", async () => {
    reset();
    const { service } = setup(flaky(2, tooEarly, { ...closed, winner: "0x00000000000000000000000000000000000000d3" }), undefined, T0 + 181);
    await service.handle(req(), { type: "autopilotStart", fields: post });
    await service.autopilotDone();
    const run = service.autopilot()!;
    expect(finalizes()).toBe(3);
    const text = run.steps.map((s) => s.text).join("\n");
    expect(text).toMatch(/Finalized\. Winner/);
    expect(text).not.toMatch(/refused to finalize/);
  });

  it("the autopilot with a clock that never catches up reports the clock, not a bare error", async () => {
    reset();
    const { service } = setup(flaky(1000), undefined, T0 + 181);
    await service.handle(req(), { type: "autopilotStart", fields: post });
    await service.autopilotDone();
    const text = service.autopilot()!.steps.map((s) => s.text).join("\n");
    expect(text).toMatch(/refused to finalize.*chain's clock/i);
  });
});

describe("a chain transaction is not called a ledger tx", () => {
  const CHAIN_ENV = { PCBX_WEB_CONTROLS: "1", PCBX_CHAIN_RPC_URL: "http://127.0.0.1:8545", PCBX_JOBBOARD_ADDRESS: "0x5fbdb2315678afecb367f032d93f642f64180aa3" };
  it("phase 1 keeps 'ledger tx'", async () => {
    const { service } = setup();
    await service.handle(req(), { type: "postJob", fields: post });
    expect(service.log()[0]!.refs).toEqual([{ label: "ledger tx", value: "L-1" }]);
  });
  it("chain mode (both chain variables in the website's env) says 'chain tx'", async () => {
    const { service } = setup(fakeKit(), CHAIN_ENV);
    await service.handle(req(), { type: "postJob", fields: post });
    expect(service.log()[0]!.refs).toEqual([{ label: "chain tx", value: "L-1" }]);
  });
  it("half a chain configuration is not chain mode", async () => {
    const { service } = setup(fakeKit(), { PCBX_WEB_CONTROLS: "1", PCBX_CHAIN_RPC_URL: "http://127.0.0.1:8545" });
    await service.handle(req(), { type: "postJob", fields: post });
    expect(service.log()[0]!.refs[0]!.label).toBe("ledger tx");
  });
});

describe("the control panel's half-configured message names PCBX_CHAIN_START_BLOCK when that is what is missing", () => {
  const ADDR = "0x00000000000000000000000000000000000000c1";
  const serviceWith = (build: () => Promise<Kit>) =>
    createControlService({ env: { PCBX_WEB_CONTROLS: "1" }, csrfToken: CSRF, secrets, now: () => T0, sleep: async () => {}, kit: () => deferredKit(ADDR, build) });

  it("a ChainConfigError for the variable: the snapshot says which variable, where to set it, and carries no value", async () => {
    const service = serviceWith(async () => { throw new ChainConfigError("PCBX_CHAIN_START_BLOCK", "is required on this chain (the block the JobBoard was deployed in)"); });
    const snap = await service.snapshot();
    expect(snap.error).toMatch(/PCBX_CHAIN_START_BLOCK/);
    expect(snap.error).toMatch(/website/i);
    expect(snap.error).not.toMatch(/https?:\/\//);
  });
  it("an action says the same", async () => {
    const service = serviceWith(async () => { throw new ChainConfigError("PCBX_CHAIN_START_BLOCK", "is required on this chain"); });
    const r = await service.handle(req(), { type: "quotes", jobId: "7" });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/PCBX_CHAIN_START_BLOCK.*website|website.*PCBX_CHAIN_START_BLOCK/is) });
  });
  it("the hint is added once, and only for that variable", async () => {
    const once = await serviceWith(async () => { throw new ChainConfigError("PCBX_CHAIN_START_BLOCK", "is required"); }).snapshot();
    expect((once.error ?? "").match(/PCBX_CHAIN_START_BLOCK/g)).toHaveLength(2); // the config error's own mention plus the hint's
    const other = await serviceWith(async () => { throw new ChainConfigError("PCBX_CHAIN_UNITS", "must be native, hedera or scaled"); }).snapshot();
    expect(other.error).toMatch(/PCBX_CHAIN_UNITS/);
    expect(other.error).not.toMatch(/PCBX_CHAIN_START_BLOCK/);
  });
  it("the error is still thrown on the next click (a failed build is not remembered)", async () => {
    let n = 0;
    const service = serviceWith(async () => { n++; throw new ChainConfigError("PCBX_CHAIN_START_BLOCK", "is required"); });
    await service.snapshot();
    await service.snapshot();
    expect(n).toBe(2);
  });
});
