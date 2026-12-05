// A revealed layout as a gallery card: the board drawn from its own .kicad_pcb (lib/boardArt.ts), the market's verdict
// as a badge, and its traits as tiles. The drawing is a render of the layout file, labelled as such, not a photo.
import Link from "next/link";
import type { BoardArt, LayoutEntry } from "../lib/boardArt.ts";
import { Hash } from "./Hash.tsx";
import { Hbar } from "./Hbar.tsx";
import { PartyName } from "./PartyName.tsx";

const n = (v: number) => Number(v.toFixed(3)); // short numbers in the SVG source

// A tall board is turned a quarter turn to fill a landscape frame (the card says so); the drawing is otherwise exact.
export const isTurned = (art: BoardArt): boolean => art.box.h > art.box.w * 1.15;

export function BoardSvg({ art, id, label }: { art: BoardArt; id: string; label: string }) {
  const { box } = art;
  const turned = isTurned(art);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const [vw, vh] = turned ? [box.h, box.w] : [box.w, box.h];
  const m = Math.max(vw, vh) * 0.1;
  const vb = `${n(cx - vw / 2 - m)} ${n(cy - vh / 2 - m)} ${n(vw + 2 * m)} ${n(vh + 2 * m)}`;
  const both = art.front.length > 0 && art.back.length > 0;
  const cu = `cu-${id}`;
  const track = (t: BoardArt["front"][number], i: number) => <line key={i} x1={n(t.x1)} y1={n(t.y1)} x2={n(t.x2)} y2={n(t.y2)} strokeWidth={n(t.w)} />;
  return (
    <svg className="board-svg" viewBox={vb} role="img" aria-label={label} preserveAspectRatio="xMidYMid meet">
      <defs>
        {/* user-space units: a gradient sized to each line's own box vanishes on a perfectly straight track */}
        <linearGradient id={cu} gradientUnits="userSpaceOnUse" x1={n(box.x)} y1={n(box.y)} x2={n(box.x + box.w)} y2={n(box.y + box.h)}>
          <stop offset="0" stopColor="#FED7AA" />
          <stop offset="0.55" stopColor="#FB923C" />
          <stop offset="1" stopColor="#EA580C" />
        </linearGradient>
      </defs>
      <g transform={turned ? `rotate(-90 ${n(cx)} ${n(cy)})` : undefined}>
      <rect className="board-svg__board" x={n(box.x)} y={n(box.y)} width={n(box.w)} height={n(box.h)} rx={n(Math.min(box.w, box.h) * 0.04)} />
      <g stroke={`url(#${cu})`} strokeLinecap="round" fill="none" opacity={both ? 0.5 : 1}>
        {art.back.map(track)}
      </g>
      <g stroke={`url(#${cu})`} strokeLinecap="round" fill="none">
        {art.front.map(track)}
      </g>
      <g className="board-svg__silk" fill="none" strokeLinecap="round">
        {art.silk.map((s, i) => (
          <line key={i} x1={n(s.x1)} y1={n(s.y1)} x2={n(s.x2)} y2={n(s.y2)} strokeWidth={n(s.w)} />
        ))}
      </g>
      <g className="board-svg__pad">
        {art.pads.map((p, i) => (
          <rect
            key={i}
            x={n(p.x - p.w / 2)}
            y={n(p.y - p.h / 2)}
            width={n(p.w)}
            height={n(p.h)}
            rx={n(p.r)}
            transform={p.angle ? `rotate(${n(-p.angle)} ${n(p.x)} ${n(p.y)})` : undefined}
          />
        ))}
        {art.vias.map((v, i) => (
          <circle key={`v${i}`} cx={n(v.x)} cy={n(v.y)} r={n(v.d / 2)} />
        ))}
      </g>
      <g className="board-svg__hole">
        {art.pads
          .filter((p) => p.drill > 0)
          .map((p, i) => (
            <circle key={i} cx={n(p.x)} cy={n(p.y)} r={n(p.drill / 2)} />
          ))}
        {art.vias.map((v, i) => (
          <circle key={`v${i}`} cx={n(v.x)} cy={n(v.y)} r={n(Math.max(v.drill, 0.2) / 2)} />
        ))}
      </g>
      </g>
    </svg>
  );
}

function verdict(e: LayoutEntry): { cls: string; text: string } {
  if (e.winner) return { cls: "win", text: "Winner" };
  if (!e.score) return { cls: "wait", text: "Not scored" };
  return e.score.pass ? { cls: "pass", text: "Passed DRC" } : { cls: "fail", text: "Failed DRC" };
}

export function BoardCard({ entry, art, missing }: { entry: LayoutEntry; art: BoardArt | null; missing: string | null }) {
  const v = verdict(entry);
  const t = art?.traits;
  const label = `Layout for job ${entry.jobId} by ${entry.designer.label}, drawn from its .kicad_pcb file`;
  return (
    <article className={`bc bc--${v.cls}`} aria-label={label}>
      <div className="bc__media">
        {art ? (
          <BoardSvg art={art} id={entry.layoutHash.slice(2, 12)} label={label} />
        ) : (
          <div className="bc__missing">
            <span>{missing ?? "Layout file not available"}</span>
          </div>
        )}
        <span className={`bc__badge bc__badge--${v.cls}`}>{v.text}</span>
        <Link className="bc__job" href={`/jobs/${entry.jobId}`}>
          Job {entry.jobId}
        </Link>
      </div>
      <div className="bc__body">
        <p className="bc__eyebrow">
          {entry.revealOrder !== null ? `Reveal ${entry.revealOrder}` : "Revealed"}
          {art && isTurned(art) ? <span className="bc__turned"> / shown turned 90 degrees</span> : null}
        </p>
        <h3 className="bc__title">
          <PartyName party={entry.designer} />
        </h3>
        <dl className="bc__traits">
          <div>
            <dt>Area</dt>
            <dd className="num">{entry.score?.areaMm2 != null ? `${entry.score.areaMm2} mm2` : "-"}</dd>
          </div>
          <div>
            <dt>Size</dt>
            <dd className="num">{t ? `${t.widthMm} x ${t.heightMm} mm` : "-"}</dd>
          </div>
          <div>
            <dt>Parts</dt>
            <dd className="num">{t ? t.parts : "-"}</dd>
          </div>
          <div>
            <dt>Holes</dt>
            <dd className="num">{t ? t.holes : "-"}</dd>
          </div>
          <div>
            <dt>Copper</dt>
            <dd className="num">{t ? `${t.copperMm} mm` : "-"}</dd>
          </div>
          <div>
            <dt>Layers</dt>
            <dd>{t ? t.layers : "-"}</dd>
          </div>
        </dl>
        <div className="bc__foot">
          <div className="bc__price">
            {entry.winner && entry.bounty !== null ? (
              <>
                <span className="bc__price-label">Won</span>
                <Hbar tinybars={entry.bounty} />
              </>
            ) : (
              <span className="bc__price-label">{entry.score ? (entry.score.pass ? "Passed, not the smallest" : "Did not pass") : "Awaiting score"}</span>
            )}
          </div>
          <Hash value={entry.layoutHash} file label="layout hash" />
        </div>
      </div>
    </article>
  );
}
