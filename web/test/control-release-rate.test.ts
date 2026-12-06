// The control panel's follow-up after a print (6 Dec test ISS-008): with PrintEscrow the payment is only LOCKED, so the panel must
// release it after PrintDone; with Ratings the client rates the job. Buttons go through the service; the panel's autopilot does both.
import type { PrintPurchase, QuoteEntry } from "@fabswarm/agent-kit";
import type { JobView } from "@fabswarm/core";
import { generatePrivateKey } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { AutopilotRunner, type AutopilotDeps } from "../lib/control/autopilot.ts";
import { newCsrfToken } from "../lib/control/guard.ts";
import { secretsFromEnvText } from "../lib/control/secrets.ts";
import { createControlService, type Kit, type Req } from "../lib/control/service.ts";
import { FRESH_JOB, FULL_JOB, T0 } from "./fixtures/jobs.ts";
import { fakeKit } from "./fixtures/fakeKit.ts";

const CSRF = newCsrfToken();
const secrets = secretsFromEnvText(`PCBX_KEY_CLIENT=${generatePrivateKey()}\n`);
const req = (): Req => ({ headers: new Headers({ host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }), csrf: CSRF });
const TX = `0x${"ab".repeat(32)}`;

function service(kit: Kit & { calls: string[] }) {
  return createControlService({ env: { PCBX_WEB_CONTROLS: "1" }, csrfToken: CSRF, kit: () => kit, secrets, now: () => T0, sleep: async () => {} });
}
function kitWith() {
  const base = fakeKit();
  return Object.assign(base, {
    releasePrint: async (jobId: number) => (base.calls.push(`release:${jobId}`), { lockId: 2, amount: 69_638_000, payee: "0x843c5e9052b5e05db890c54a4be0ed15c41ebe2a", tx: TX }),
    rateJob: async (jobId: number, m: string, ms: number, ds: number) => (base.calls.push(`rate:${jobId}:${m}:${ms}:${ds}`), { lines: [`manufacturer ${ms}/5`, `designer ${ds}/5`], refs: [{ label: "manufacturer rating tx", value: TX }] }),
  });
}

describe("control panel: release and rate after a print", () => {
  it("Release payment releases the lock through the kit and logs the release transaction", async () => {
    const kit = kitWith();
    const s = service(kit);
    const r = await s.handle(req(), { type: "release", jobId: "12" });
    expect(r).toMatchObject({ ok: true, jobId: 12, message: expect.stringMatching(/Released lock 2: 0\.69638 HBAR/) });
    expect(kit.calls).toEqual(["release:12"]);
    expect(s.log()[0]).toMatchObject({ action: "Released the print payment", refs: [{ label: "release tx", value: TX }] });
  });

  it("Rate rates the manufacturer and the winner through the kit; a bad score never reaches it", async () => {
    const kit = kitWith();
    const s = service(kit);
    expect(await s.handle(req(), { type: "rate", jobId: "12", manufacturer: "mill.fabswarm.eth", manufacturerScore: "5", designerScore: "5" })).toMatchObject({ ok: true, lines: ["manufacturer 5/5", "designer 5/5"] });
    expect(await s.handle(req(), { type: "rate", jobId: "12", manufacturer: "mill.fabswarm.eth", manufacturerScore: "6", designerScore: "5" })).toMatchObject({ ok: false, code: "BAD_SCORE" });
    expect(kit.calls).toEqual(["rate:12:mill.fabswarm.eth:5:5"]);
  });

  it("a kit without escrow or ratings answers so instead of pretending", async () => {
    const s = service(fakeKit());
    expect(await s.handle(req(), { type: "release", jobId: "12" })).toMatchObject({ ok: false, code: "NO_ESCROW" });
    expect(await s.handle(req(), { type: "rate", jobId: "12", manufacturer: "mill.fabswarm.eth", manufacturerScore: "5", designerScore: "5" })).toMatchObject({ ok: false, code: "NO_RATINGS" });
  });
});

describe("the panel's autopilot releases and rates after the print", () => {
  const q = (manufacturer: string, amount: string, ok: boolean, expected: number, reasons: string[] = []): QuoteEntry =>
    ({ manufacturer, amount, req: null, verdict: { ok, expected, reasons } as QuoteEntry["verdict"] }) as QuoteEntry;
  const bought = (manufacturer: string): PrintPurchase => ({ jobId: 3, manufacturer, amount: 67640000, paymentRef: TX, transactionId: TX, status: "printing", printStatusLink: "x", manifestHash: null, resumed: false });
  function world(doneAfterPay: boolean) {
    let now = T0;
    let paidAt: number | null = null;
    const calls: string[] = [];
    const posted = { ...FRESH_JOB, scoreDl: T0 + 180 };
    const deps: AutopilotDeps = {
      now: () => now,
      sleep: async (ms) => void (now += Math.ceil(ms / 1000)),
      post: async () => ({ jobId: 3, scoreDl: posted.scoreDl }),
      getJob: async (): Promise<JobView> => ({ ...FULL_JOB, jobId: 3, scoreDl: posted.scoreDl, state: doneAfterPay && paidAt !== null && now >= paidAt + 3 ? "Done" : paidAt !== null ? "Printing" : "Scoring" }),
      finalize: async () => ({ winner: "0x00000000000000000000000000000000000000d3" }),
      quotes: async () => [q("sim.fabswarm.eth", "54348000", false, 38820000, ["AMOUNT"]), q("mill.fabswarm.eth", "67640000", true, 67640000)],
      pay: async (_id, m) => ((paidAt = now), calls.push(`pay:${m}`), bought(m)),
      release: async (id) => (calls.push(`release:${id}`), { ok: true, message: "Released lock 2: 0.6764 HBAR to mill." }),
      rate: async (id, m, ms, ds) => (calls.push(`rate:${id}:${m}:${ms}:${ds}`), { ok: true, message: `Rated job ${id} on chain.`, lines: [`manufacturer ${ms}/5`] }),
    };
    return { deps, calls };
  }

  it("print done: pay, then release, then rate the mill 5 and the winner 5", async () => {
    const w = world(true);
    const run = await new AutopilotRunner().start({ preset: "sensor-led", bountyTinybar: 100_000_000, windowMinutes: 1 }, w.deps).done;
    expect(w.calls).toEqual(["pay:mill.fabswarm.eth", "release:3", "rate:3:mill.fabswarm.eth:5:5"]);
    expect(run.status).toBe("done");
    expect(run.steps.map((s) => s.text).join("\n")).toMatch(/Released lock 2[\s\S]*Rated job 3 on chain/);
  });

  it("print not finished in time: nothing is released, the mill is rated 2", async () => {
    const w = world(false);
    await new AutopilotRunner().start({ preset: "sensor-led", bountyTinybar: 100_000_000, windowMinutes: 1 }, w.deps).done;
    expect(w.calls).toEqual(["pay:mill.fabswarm.eth", "rate:3:mill.fabswarm.eth:2:5"]);
  });
});
