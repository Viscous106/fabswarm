import { describe, expect, it } from "vitest";
import { boardRows } from "../lib/board.ts";
import { buildNameBook } from "../lib/names.ts";
import { EVENTS } from "./fixtures/events.ts";
import { FRESH_JOB, FULL_JOB, REFUNDED_JOB, T0 } from "./fixtures/jobs.ts";
import { NAME_RECORDS } from "./fixtures/registry.ts";

const book = buildNameBook(NAME_RECORDS);
const rows = boardRows([FRESH_JOB, REFUNDED_JOB, FULL_JOB], EVENTS, book);
const row = (id: number) => rows.find((r) => r.job.jobId === id)!;

describe("boardRows: what the job board shows for each job", () => {
  it("keeps the order the API gave (newest first)", () => {
    expect(rows.map((r) => r.job.jobId)).toEqual([3, 2, 1]);
  });

  it("counts the designers at each stage", () => {
    expect(row(1).designers).toEqual({ committed: 3, revealed: 3, scored: 3, passed: 3 });
    expect(row(2).designers).toEqual({ committed: 1, revealed: 1, scored: 1, passed: 0 });
    expect(row(3).designers).toEqual({ committed: 0, revealed: 0, scored: 0, passed: 0 });
  });

  it("names the winner and the area that won", () => {
    expect(row(1).winner).toMatchObject({ name: "d3.fabswarm.eth", simulated: false });
    expect(row(1).winnerArea).toBe(812);
    expect(row(2).winner).toBeNull();
    expect(row(2).winnerArea).toBeNull();
  });

  it("counts the quotes the client agent refused and accepted", () => {
    expect(row(1).quotes).toEqual({ refused: 1, accepted: 1 });
    expect(row(2).quotes).toEqual({ refused: 0, accepted: 0 });
  });

  it("shows who was paid for the print, and how much", () => {
    expect(row(1).printPaid).toMatchObject({ amount: 67_640_000, to: { name: "mill.fabswarm.eth" } });
    expect(row(2).printPaid).toBeNull();
  });

  it("reports the last time anything happened to the job", () => {
    expect(row(1).lastAt).toBe(T0 + 90);
    expect(row(2).lastAt).toBe(T0 + 131);
    expect(row(3).lastAt).toBeNull();
  });
});
