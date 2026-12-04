import { describe, expect, it } from "vitest";
import { buildFlow } from "../lib/flow.ts";
import { buildNameBook } from "../lib/names.ts";
import { CLIENT, D3, MILL, STRANGER } from "./fixtures/addresses.ts";
import { EVENTS } from "./fixtures/events.ts";
import { NAME_RECORDS } from "./fixtures/registry.ts";

const book = buildNameBook(NAME_RECORDS);
const flow = buildFlow(EVENTS, book);
const group = (jobId: number) => flow.find((g) => g.jobId === jobId)!;

describe("buildFlow: every payment as from to, and every refusal", () => {
  it("groups by job, newest job first, and puts funding last", () => {
    expect(flow.map((g) => g.jobId)).toEqual([2, 1, 0]);
  });

  it("lists job 1's money in the order it moved, with the refusal where it happened", () => {
    expect(group(1).rows.map((r) => r.mark)).toEqual(["①", "③", "③", "③", "④", "✗", "②"]);
  });

  it("shows a payment as from, to, reason and amount", () => {
    const award = group(1).rows.find((r) => r.mark === "④")!;
    expect(award).toMatchObject({ kind: "payment", txId: "L-6", reason: "award", amount: 500_000_000, title: "Bounty to the winner" });
    expect(award.from.label).toBe("escrow, job 1");
    expect(award.to?.name).toBe("d3.fabswarm.eth");
  });

  it("resolves ③ and ② by the registry-resolved recipient", () => {
    const fees = group(1).rows.filter((r) => r.mark === "③");
    expect(fees.map((f) => f.from.name)).toEqual(["d1.fabswarm.eth", "d2.fabswarm.eth", "d3.fabswarm.eth"]);
    expect(fees.every((f) => f.to?.name === "verifier.fabswarm.eth")).toBe(true);
    const print = group(1).rows.find((r) => r.mark === "②")!;
    expect(print.to?.name).toBe("mill.fabswarm.eth");
    expect(print.amount).toBe(67_640_000);
  });

  it("shows the refused quote as a red row with the quoted and the expected amount, and no payment", () => {
    const refusal = group(1).rows.find((r) => r.kind === "refusal")!;
    expect(refusal).toMatchObject({ mark: "✗", title: "REFUSED, no payment", amount: null, txId: null, jobId: 1 });
    expect(refusal.to).toMatchObject({ name: "sim.fabswarm.eth", simulated: true });
    expect(refusal.refusal).toMatchObject({ quoted: "54348000", expected: 38820000, reasons: ["AMOUNT"] });
  });

  it("does not list an accepted quote as a payment: the print payment is the row", () => {
    expect(group(1).rows.filter((r) => r.kind === "refusal")).toHaveLength(1);
  });

  it("shows a refund as ↺", () => {
    expect(group(2).rows.map((r) => r.mark)).toEqual(["①", "③", "↺"]);
  });

  it("keeps the faucet funding in its own group, marked as funding", () => {
    expect(group(0).rows).toHaveLength(1);
    expect(group(0).rows[0]).toMatchObject({ kind: "payment", reason: "faucet", txId: "L-1" });
    expect(group(0).rows[0]?.from.label).toBe("faucet");
    expect(group(0).rows[0]?.to?.address).toBe(CLIENT);
  });

  it("resolves addresses the registry does not know to the raw address, unlisted", () => {
    const events = [
      ...EVENTS,
      { seq: 99, type: "Payment" as const, jobId: 1, ts: 1, data: { txId: "L-99", from: CLIENT, to: STRANGER, amount: 5, reason: "402-payment", memo: null } },
    ];
    const row = buildFlow(events, book).find((g) => g.jobId === 1)!.rows.at(-1)!;
    expect(row.to).toMatchObject({ label: STRANGER, listed: false });
    expect(row.mark).toBe("?");
  });

  it("is empty for an empty log", () => {
    expect(buildFlow([], book)).toEqual([]);
  });

  it("ignores events that are not payments or refusals", () => {
    expect(buildFlow(EVENTS.filter((e) => e.type === "Committed"), book)).toEqual([]);
  });

  it("totals what each group moved, leaving out the bounty's two legs so it is not counted twice", () => {
    // job 1: three fees + print payment, not the bounty into escrow nor the award out of it
    expect(group(1).paidOut).toBe(3 * 10_000_000 + 67_640_000);
    expect(group(2).paidOut).toBe(10_000_000);
    expect(group(0).paidOut).toBe(0);
  });

  it("knows the payment recipients used above", () => {
    expect(D3).toBeTruthy();
    expect(MILL).toBeTruthy();
  });
});
