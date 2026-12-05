// A revealed layout as something to look at: the parsed .kicad_pcb (packages/board-eval, the same parser the ranking
// uses) turned into drawable shapes in millimetres, plus the traits its gallery card lists. Pure: no fetching, no React.
// The drawing is a render of the layout file, not a photo of a made board, and the pages say so.
import { readBoard, type Board } from "@fabswarm/board-eval";
import type { BoardEvent } from "@fabswarm/core";
import { bool, int, str } from "./events.ts";
import { describeAddress, normalizeAccount, type NameBook, type Party } from "./names.ts";

export interface ArtPad {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number; // corner radius
  angle: number; // degrees, KiCad's (counter-clockwise on screen)
  drill: number;
}
export interface ArtLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  w: number;
}
export interface BoardArt {
  box: { x: number; y: number; w: number; h: number }; // the outline (Edge.Cuts bounding box), mm
  front: ArtLine[]; // F.Cu tracks
  back: ArtLine[]; // B.Cu tracks
  pads: ArtPad[];
  vias: { x: number; y: number; d: number; drill: number }[];
  silk: ArtLine[];
  traits: BoardTraits;
}
export interface BoardTraits {
  widthMm: number;
  heightMm: number;
  parts: number;
  pads: number;
  tracks: number; // track segments
  copperMm: number; // total track length
  holes: number; // drilled pads and vias
  layers: string; // "B.Cu", "F.Cu" or "F.Cu + B.Cu"
}

const mm = (v: number) => v / 100; // board-eval works in hundredths of a mm
const round1 = (v: number) => Math.round(v * 10) / 10;

export function boardArt(board: Board): BoardArt | null {
  const o = board.outline;
  if (!o || o.x1 <= o.x0 || o.y1 <= o.y0) return null; // no outline: nothing honest to frame
  const line = (s: Board["segments"][number]): ArtLine => ({ x1: mm(s.x1), y1: mm(s.y1), x2: mm(s.x2), y2: mm(s.y2), w: Math.max(mm(s.width), 0.1) });
  const front = board.segments.filter((s) => s.layer === "F.Cu").map(line);
  const back = board.segments.filter((s) => s.layer === "B.Cu").map(line);
  const pads: ArtPad[] = board.footprints.flatMap((f) =>
    f.pads.map((p) => {
      const w = mm(p.w || p.drill * 1.8 || 100);
      const h = mm(p.h || p.drill * 1.8 || 100);
      const r = p.shape === "circle" || p.shape === "oval" ? Math.min(w, h) / 2 : p.shape === "roundrect" ? Math.min(w, h) * 0.25 : 0;
      return { x: mm(p.x), y: mm(p.y), w, h, r, angle: p.angle, drill: mm(p.drill) };
    }),
  );
  const silk: ArtLine[] = board.footprints.flatMap((f) => f.silk.map(([x1, y1, x2, y2]) => ({ x1: mm(x1), y1: mm(y1), x2: mm(x2), y2: mm(y2), w: 0.15 })));
  const vias = board.vias.map((v) => ({ x: mm(v.x), y: mm(v.y), d: Math.max(mm(v.size), 0.3), drill: mm(v.drill) }));
  const length = board.segments.reduce((s, t) => s + Math.hypot(t.x2 - t.x1, t.y2 - t.y1), 0);
  const layerNames = [front.length > 0 ? "F.Cu" : null, back.length > 0 ? "B.Cu" : null].filter((x): x is string => x !== null);
  return {
    box: { x: mm(o.x0), y: mm(o.y0), w: mm(o.x1 - o.x0), h: mm(o.y1 - o.y0) },
    front,
    back,
    pads,
    vias,
    silk,
    traits: {
      widthMm: round1(mm(o.x1 - o.x0)),
      heightMm: round1(mm(o.y1 - o.y0)),
      parts: board.footprints.length,
      pads: pads.length,
      tracks: board.segments.length,
      copperMm: Math.round(mm(length)),
      holes: pads.filter((p) => p.drill > 0).length + vias.length,
      layers: layerNames.length === 0 ? "none routed" : layerNames.join(" + "),
    },
  };
}

// Parses layout bytes; null when they are not a readable board (the card then says so, never guesses a picture).
export function artFromBytes(bytes: Uint8Array): BoardArt | null {
  try {
    return boardArt(readBoard(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

// One revealed layout, with what the market decided about it.
export interface LayoutEntry {
  jobId: number;
  designer: Party;
  layoutHash: string;
  revealOrder: number | null;
  revealedAt: number;
  score: { pass: boolean; areaMm2: number | null } | null; // null: not scored
  winner: boolean;
  bounty: number | null; // tinybars, on the winner only
}

// Every Revealed event (optionally one job's), newest job first and, within a job, the winner first then by reveal order.
export function layoutEntries(
  events: readonly BoardEvent[],
  book: NameBook,
  jobs: readonly { jobId: number; winner?: string | null; bounty: number }[],
  jobId?: number,
): LayoutEntry[] {
  const byJob = new Map(jobs.map((j) => [j.jobId, j]));
  const scores = new Map<string, { pass: boolean; areaMm2: number | null }>();
  for (const e of events) {
    if (e.type !== "Scored") continue;
    const d = str(e.data, "designer");
    const pass = bool(e.data, "pass");
    if (d && pass !== null) scores.set(`${e.jobId}:${normalizeAccount(d)}`, { pass, areaMm2: int(e.data, "areaMm2") });
  }
  const out: LayoutEntry[] = [];
  for (const e of events) {
    if (e.type !== "Revealed" || (jobId !== undefined && e.jobId !== jobId)) continue;
    const d = str(e.data, "designer");
    const h = str(e.data, "layoutHash");
    if (!d || !h) continue;
    const job = byJob.get(e.jobId);
    const winner = !!job?.winner && normalizeAccount(job.winner) === normalizeAccount(d);
    out.push({
      jobId: e.jobId,
      designer: describeAddress(book, d),
      layoutHash: h,
      revealOrder: int(e.data, "order"),
      revealedAt: e.ts,
      score: scores.get(`${e.jobId}:${normalizeAccount(d)}`) ?? null,
      winner,
      bounty: winner && job ? job.bounty : null,
    });
  }
  return out.sort((a, b) => b.jobId - a.jobId || Number(b.winner) - Number(a.winner) || (a.revealOrder ?? 99) - (b.revealOrder ?? 99));
}
