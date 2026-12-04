// How good is a designer's board? Measured straight from the .kicad_pcb, with no KiCad install:
//   size       the board outline (what the client pays for and what wins the bounty),
//   tightness  how much of that board the parts' courtyards actually use, and how close the parts sit,
//   routing    total track length and via count (shorter routes and fewer vias are better boards),
//   capability the finest track and smallest drill on the board (what a fab's capability limits are checked against).
// Lengths are integer hundredths of a mm, areas whole mm2, ratios integer per-mille, so results are exact and
// reproducible across machines.
import { type Board, type Box, grow, readBoard } from "./board.ts";

export interface Evaluation {
  width: number;
  height: number;
  areaMm2: number;
  parts: number;
  partsAreaMm2: number; // sum of the parts' courtyard areas
  placementAreaMm2: number; // the box around every courtyard
  utilization: number; //  per mille of the board covered by courtyards: higher is tighter
  placementFill: number; //  per mille of the board inside the placement box: low means unused margin around the parts
  meanGap: number; // mean distance from each part's courtyard to its nearest neighbour's (0 if they touch)
  minEdgeGap: number | null; // closest any courtyard comes to the board edge
  overlaps: number; // pairs of courtyards that overlap (parts placed on top of each other)
  trackLength: number;
  segments: number;
  vias: number;
  holes: number; // drilled pads plus vias
  minTrack: number | null;
  minDrill: number | null;
  missingCourtyards: string[]; // refs whose footprint has no courtyard (their pads stand in for it)
}

const area = (b: Box): number => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0); // in (0.01 mm)2
const toMm2 = (a: number): number => Math.floor(a / 10000);

// Gap between two boxes: 0 if they touch or overlap.
export function boxGap(a: Box, b: Box): number {
  const dx = Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
  const dy = Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
  return Math.round(Math.hypot(dx, dy));
}
const overlap = (a: Box, b: Box): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

export function evaluateBoard(board: Board): Evaluation {
  if (!board.outline) throw new Error("the board has no outline on Edge.Cuts");
  const o = board.outline;
  const width = o.x1 - o.x0;
  const height = o.y1 - o.y0;
  const boardArea = area(o);

  const missingCourtyards: string[] = [];
  const boxes: Box[] = board.footprints.map((f) => {
    if (f.courtyard) return f.courtyard;
    missingCourtyards.push(f.ref);
    let b: Box | null = null;
    for (const p of f.pads) b = grow(b, p.x, p.y);
    return b ?? { x0: f.x, y0: f.y, x1: f.x, y1: f.y };
  });

  const partsArea = boxes.reduce((s, b) => s + area(b), 0);
  let placement: Box | null = null;
  for (const b of boxes) placement = grow(grow(placement, b.x0, b.y0), b.x1, b.y1);
  const placementArea = placement ? area(placement) : 0;

  let gapSum = 0;
  let overlaps = 0;
  for (let i = 0; i < boxes.length; i++) {
    let nearest = Infinity;
    for (let j = 0; j < boxes.length; j++) {
      if (i === j) continue;
      nearest = Math.min(nearest, boxGap(boxes[i]!, boxes[j]!));
      if (j > i && overlap(boxes[i]!, boxes[j]!)) overlaps++;
    }
    if (Number.isFinite(nearest)) gapSum += nearest;
  }
  const meanGap = boxes.length > 1 ? Math.round(gapSum / boxes.length) : 0;
  const minEdgeGap = boxes.length === 0 ? null : Math.min(...boxes.map((b) => Math.min(b.x0 - o.x0, b.y0 - o.y0, o.x1 - b.x1, o.y1 - b.y1)));

  const trackLength = board.segments.reduce((s, t) => s + Math.round(Math.hypot(t.x2 - t.x1, t.y2 - t.y1)), 0);
  const drills = [...board.footprints.flatMap((f) => f.pads.map((p) => p.drill)), ...board.vias.map((v) => v.drill)].filter((d) => d > 0);
  const widths = board.segments.map((s) => s.width).filter((w) => w > 0);

  return {
    width,
    height,
    areaMm2: toMm2(width * height),
    parts: board.footprints.length,
    partsAreaMm2: toMm2(partsArea),
    placementAreaMm2: toMm2(placementArea),
    utilization: boardArea > 0 ? Math.floor((partsArea * 1000) / boardArea) : 0,
    placementFill: boardArea > 0 ? Math.floor((placementArea * 1000) / boardArea) : 0,
    meanGap,
    minEdgeGap,
    overlaps,
    trackLength,
    segments: board.segments.length,
    vias: board.vias.length,
    holes: drills.length,
    minTrack: widths.length ? Math.min(...widths) : null,
    minDrill: drills.length ? Math.min(...drills) : null,
    missingCourtyards,
  };
}

export function evaluateFile(text: string): Evaluation {
  return evaluateBoard(readBoard(text));
}

export interface Entry {
  id: string; // a name or address for the table
  order: number; // reveal order: the earlier reveal wins a full tie, as on the job board
  pass: boolean | null; // the verifier's verdict, if known
  evaluation: Evaluation | null; // null when the file is not a readable board
  error?: string;
}

// Rank like the job board, then break its ties by board quality:
//   1. boards that passed the verifier (unknown counts as passing, failing goes last; unreadable files go after that),
//   2. smallest area (what wins the bounty and what the client pays for),
//   3. shortest total track length, 4. fewest vias, 5. earliest reveal.
// Within one job every board holds the same parts, so a smaller board is also a tighter one; utilization and the
// mean gap are reported to explain the ranking and to compare designers across jobs, not as a separate vote.
export function rank(entries: Entry[]): Entry[] {
  const tier = (e: Entry) => (e.evaluation === null ? 3 : e.pass === false ? 2 : 0);
  return [...entries].sort((a, b) => {
    const t = tier(a) - tier(b);
    if (t !== 0) return t;
    if (a.evaluation && b.evaluation) {
      const ea = a.evaluation;
      const eb = b.evaluation;
      if (ea.areaMm2 !== eb.areaMm2) return ea.areaMm2 - eb.areaMm2;
      if (ea.trackLength !== eb.trackLength) return ea.trackLength - eb.trackLength;
      if (ea.vias !== eb.vias) return ea.vias - eb.vias;
    }
    return a.order - b.order;
  });
}
