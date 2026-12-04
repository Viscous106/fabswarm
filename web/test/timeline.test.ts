import type { BoardEvent } from "@fabswarm/core";
import { describe, expect, it } from "vitest";
import { buildNameBook } from "../lib/names.ts";
import { buildTimeline, type TimelineStep } from "../lib/timeline.ts";
import { CLIENT, D1, D3, DRAFT_HASH, LAYOUT_D3, MILL, PHOTO_HASH, REPORT_D3, RULES_HASH, SIM } from "./fixtures/addresses.ts";
import { EVENTS, eventsOf } from "./fixtures/events.ts";
import { FRESH_JOB, FULL_JOB, REFUNDED_JOB, T0 } from "./fixtures/jobs.ts";
import { NAME_RECORDS } from "./fixtures/registry.ts";

const book = buildNameBook(NAME_RECORDS);
const opts = { names: book, apiUrl: "http://localhost:8787", image: "fabswarm-pipeline:dev" };
const stateSteps = (steps: TimelineStep[]) => steps.filter((s) => s.kind !== "payment" && s.kind !== "quote");

describe("buildTimeline on a job that went through the whole cycle", () => {
  const steps = buildTimeline(FULL_JOB, EVENTS, opts);

  it("has one step per state change, in order", () => {
    expect(stateSteps(steps).map((s) => s.label)).toEqual([
      "Posted",
      "Committed",
      "Committed",
      "Committed",
      "Revealed",
      "Revealed",
      "Revealed",
      "Scored",
      "Scored",
      "Scored",
      "Finalized",
      "PrintStarted",
      "PrintDone",
    ]);
  });

  it("starts with Posted even though the API logs the bounty payment first", () => {
    expect(steps[0]?.label).toBe("Posted");
    expect(steps[1]).toMatchObject({ kind: "payment", label: "Bounty escrowed" });
  });

  it("includes the bounty payment as a ledger transaction proof", () => {
    const bounty = steps.find((s) => s.kind === "payment" && s.mark === "①");
    expect(bounty).toBeDefined();
    expect(bounty?.proof).toEqual({ kind: "ledgerTx", value: "L-2" });
    expect(bounty?.amount).toBe(500_000_000);
  });

  it("tags each payment with the HLD's number", () => {
    const marks = steps.filter((s) => s.kind === "payment").map((s) => s.mark);
    expect(marks).toEqual(["①", "③", "③", "③", "④", "②"]);
  });

  it("keeps only this job's events", () => {
    const steps2 = buildTimeline(REFUNDED_JOB, EVENTS, opts);
    expect(steps2.every((s) => s.seq >= 23)).toBe(true);
    expect(steps).toHaveLength(eventsOf(1).length);
  });

  it("gives every step a time from its event", () => {
    expect(steps[0]?.at).toBe(T0);
    expect(steps.at(-1)?.at).toBe(T0 + 90);
    for (const s of steps) expect(Number.isInteger(s.at)).toBe(true);
  });

  it("proves Posted with the draft hash (and the rules hash)", () => {
    const posted = steps[0]!;
    expect(posted.proof).toEqual({ kind: "hash", value: DRAFT_HASH, file: true, label: "draft" });
    expect(posted.also).toContainEqual({ kind: "hash", value: RULES_HASH, file: true, label: "rules" });
    expect(posted.actor?.address).toBe(CLIENT);
    expect(posted.amount).toBe(500_000_000);
  });

  it("proves Committed with the commitment, which is not a stored file", () => {
    const c = steps.find((s) => s.label === "Committed")!;
    expect(c.proof).toMatchObject({ kind: "hash", file: false, label: "commitment" });
    expect(c.actor?.name).toBe("d1.fabswarm.eth");
  });

  it("proves Revealed with the layout hash, a stored file", () => {
    const r = steps.filter((s) => s.label === "Revealed").at(-1)!;
    expect(r.proof).toEqual({ kind: "hash", value: LAYOUT_D3, file: true, label: "layout" });
    expect(r.detail).toBe("reveal 3");
  });

  it("proves Scored with the report hash and offers a reproducible verify command", () => {
    const scored = steps.filter((s) => s.label === "Scored");
    const d3 = scored.at(-1)!;
    expect(d3.proof).toEqual({ kind: "hash", value: REPORT_D3, file: true, label: "report" });
    expect(d3.detail).toBe("passed, 812 mm²");
    const cmd = d3.also.find((p) => p.kind === "command");
    expect(cmd).toBeDefined();
    expect(cmd!.value).toContain("docker run --rm");
    expect(cmd!.value).toContain("fabswarm-pipeline:dev verify");
    expect(cmd!.value).toContain(`--layout-hash ${LAYOUT_D3}`);
    expect(cmd!.value).toContain(`--draft-hash ${DRAFT_HASH}`);
    expect(cmd!.value).toContain(`--rules-hash ${RULES_HASH}`);
    expect(cmd!.value).toContain("--job 1");
    expect(cmd!.value).toContain(`--designer ${D3}`);
    expect(cmd!.value).toContain(REPORT_D3);
  });

  it("uses the image the report was made with when it is known", () => {
    const withImage = buildTimeline(FULL_JOB, EVENTS, { ...opts, reportImages: { [REPORT_D3]: "sha256:abc123" } });
    const d3 = withImage.filter((s) => s.label === "Scored").at(-1)!;
    expect(d3.also.find((p) => p.kind === "command")!.value).toContain("--image sha256:abc123");
  });

  it("a failed score is still a Scored step, with its reason in the detail", () => {
    const refunded = buildTimeline(REFUNDED_JOB, EVENTS, opts);
    const s = refunded.find((x) => x.label === "Scored")!;
    expect(s.detail).toBe("did not pass");
    expect(s.proof).toMatchObject({ kind: "hash", file: true, label: "report" });
  });

  it("proves Finalized by the winner and the amount; the payment step carries the ledger proof", () => {
    const f = steps.find((s) => s.label === "Finalized")!;
    expect(f.actor?.name).toBe("d3.fabswarm.eth");
    expect(f.amount).toBe(500_000_000);
    expect(f.detail).toBe("smallest passing board, 812 mm² of 3 scored");
    const award = steps.find((s) => s.mark === "④")!;
    expect(award.proof).toEqual({ kind: "ledgerTx", value: "L-6" });
    expect(award.actor?.label).toBe("escrow, job 1");
    expect(award.to?.name).toBe("d3.fabswarm.eth");
  });

  it("proves PrintStarted with the payment's ledger tx and PrintDone with the photo hash", () => {
    const started = steps.find((s) => s.label === "PrintStarted")!;
    expect(started.proof).toEqual({ kind: "ledgerTx", value: "L-7" });
    expect(started.actor?.name).toBe("mill.fabswarm.eth");
    const done = steps.find((s) => s.label === "PrintDone")!;
    expect(done.proof).toEqual({ kind: "hash", value: PHOTO_HASH, file: true, label: "photo" });
  });

  it("shows the quote verdicts: a refused one in the bad tone, an accepted one plain", () => {
    const quotes = steps.filter((s) => s.kind === "quote");
    expect(quotes.map((q) => q.label)).toEqual(["Quote refused", "Quote accepted"]);
    const [refused, accepted] = quotes as [TimelineStep, TimelineStep];
    expect(refused.tone).toBe("bad");
    expect(refused.refused).toBe(true);
    expect(refused.actor).toMatchObject({ name: "sim.fabswarm.eth", simulated: true });
    expect(refused.detail).toBe("quoted 0.54348 HBAR, rate card says 0.3882 (AMOUNT)");
    expect(accepted.tone).toBe("plain");
    expect(accepted.refused).toBe(false);
    expect(accepted.detail).toBe("quoted 0.6764 HBAR, rate card says 0.6764");
  });

  it("proves a quote verdict with the agent's signature", () => {
    const refused = steps.find((s) => s.label === "Quote refused")!;
    expect(refused.proof).toMatchObject({ kind: "hash", file: false, label: "signature" });
    expect(refused.proof?.value).toMatch(/^0x[0-9a-f]{130}$/);
  });

  it("puts the refusal before the print payment, as it happened", () => {
    const order = steps.map((s) => s.label);
    expect(order.indexOf("Quote refused")).toBeLessThan(order.indexOf("Print payment"));
    expect(order.indexOf("Print payment")).toBeLessThan(order.indexOf("PrintStarted"));
  });
});

describe("buildTimeline on a refunded job", () => {
  const steps = buildTimeline(REFUNDED_JOB, EVENTS, opts);

  it("ends with Refunded", () => {
    expect(steps.at(-1)?.label).toBe("Refunded");
    expect(stateSteps(steps).map((s) => s.label)).toEqual(["Posted", "Committed", "Revealed", "Scored", "Refunded"]);
  });

  it("shows the refund payment as the job's ↺", () => {
    const refund = steps.find((s) => s.mark === "↺")!;
    expect(refund).toMatchObject({ kind: "payment", label: "Bounty refunded", amount: 200_000_000 });
    expect(refund.proof).toEqual({ kind: "ledgerTx", value: "L-10" });
  });
});

describe("buildTimeline edge cases", () => {
  it("is empty for a job with no events", () => {
    expect(buildTimeline(FRESH_JOB, EVENTS, opts)).toEqual([]);
    expect(buildTimeline(FULL_JOB, [], opts)).toEqual([]);
  });

  it("works without a registry: payments that need a name stay unclassified, others still tag", () => {
    const steps = buildTimeline(FULL_JOB, EVENTS);
    expect(steps.filter((s) => s.kind === "payment").map((s) => s.mark)).toEqual(["①", "?", "?", "?", "④", "?"]);
    expect(steps[0]?.actor?.listed).toBe(false);
  });

  it("turns a quote with ok:false into a refused step even if the reason is unknown", () => {
    const odd: BoardEvent = {
      seq: 999, type: "QuoteLog", jobId: 1, ts: T0 + 50,
      data: { jobId: 1, manufacturer: "ghost.fabswarm.eth", ok: false, amount: "12", expected: 7, reasons: ["SOMETHING_NEW"], signer: CLIENT, ts: T0 + 50, signature: `0x${"ab".repeat(65)}` },
    };
    const step = buildTimeline(FULL_JOB, [...EVENTS, odd], opts).at(-1)!;
    expect(step).toMatchObject({ label: "Quote refused", refused: true, tone: "bad" });
    expect(step.detail).toContain("SOMETHING_NEW");
    expect(step.actor).toMatchObject({ name: "ghost.fabswarm.eth", listed: false });
  });

  it("shows a malformed quote amount as it was sent", () => {
    const odd: BoardEvent = {
      seq: 999, type: "QuoteLog", jobId: 1, ts: T0 + 50,
      data: { jobId: 1, manufacturer: "sim.fabswarm.eth", ok: false, amount: "not-a-number", expected: 0, reasons: ["MALFORMED"], signer: CLIENT, ts: T0 + 50, signature: `0x${"ab".repeat(65)}` },
    };
    const step = buildTimeline(FULL_JOB, [odd], opts)[0]!;
    expect(step.detail).toBe("quoted not-a-number HBAR, rate card says 0 (MALFORMED)");
  });

  it("skips events it does not understand instead of failing", () => {
    const junk: BoardEvent[] = [
      { seq: 1, type: "Committed", jobId: 1, data: {}, ts: T0 },
      { seq: 2, type: "Payment", jobId: 1, data: { txId: "L-1" }, ts: T0 },
      { seq: 3, type: "QuoteLog", jobId: 1, data: { nope: true }, ts: T0 },
      { seq: 4, type: "Mystery" as BoardEvent["type"], jobId: 1, data: {}, ts: T0 },
    ];
    expect(buildTimeline(FULL_JOB, junk, opts)).toEqual([]);
  });

  it("does not need the reveal in the job view to build a verify command: the event has the layout hash", () => {
    const stripped = { ...FULL_JOB, reveals: [] };
    const scored = buildTimeline(stripped, EVENTS, opts).filter((s) => s.label === "Scored");
    expect(scored.at(-1)!.also.some((p) => p.kind === "command" && p.value.includes(`--layout-hash ${LAYOUT_D3}`))).toBe(true);
  });

  it("offers no verify command for a designer who never revealed", () => {
    const lonely: BoardEvent[] = [
      { seq: 1, type: "Scored", jobId: 1, ts: T0, data: { designer: D1, pass: true, areaMm2: 9, reportHash: REPORT_D3 } },
    ];
    const step = buildTimeline({ ...FULL_JOB, reveals: [] }, lonely, opts)[0]!;
    expect(step.also).toEqual([]);
  });

  it("tells the SIMULATED manufacturer apart on a print it should never have received", () => {
    const evs: BoardEvent[] = [{ seq: 1, type: "PrintStarted", jobId: 1, ts: T0, data: { manufacturer: SIM, paymentRef: "L-9" } }];
    expect(buildTimeline(FULL_JOB, evs, opts)[0]?.actor?.simulated).toBe(true);
    expect(buildTimeline(FULL_JOB, [{ ...evs[0]!, data: { manufacturer: MILL, paymentRef: "L-9" } }], opts)[0]?.actor?.simulated).toBe(false);
  });
});
