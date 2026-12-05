import type { Metadata } from "next";
import Link from "next/link";
import { BoardCard } from "../../components/BoardCard.tsx";
import { ApiDown, Empty } from "../../components/Empty.tsx";
import { config, guard, loaders } from "../../lib/server.ts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Boards" };

// Every board the designer agents have revealed, drawn from its own .kicad_pcb: winners first in each job.
export default async function BoardsPage() {
  const r = await guard(() => loaders.loadGallery());
  if (r.down) {
    return (
      <div className="page wrap">
        <ApiDown apiUrl={config.apiUrl} problem={r.problem} />
      </div>
    );
  }
  const { cards, jobs, winners, drawn } = r.value;
  const winning = cards.filter((c) => c.entry.winner);
  const rest = cards.filter((c) => !c.entry.winner);

  return (
    <div className="page wrap">
      <header className="page__head">
        <p className="eyebrow enter" style={{ ["--i" as string]: 0 }}>
          Gallery
        </p>
        <h1 className="title enter" style={{ ["--i" as string]: 1 }}>
          Boards the agents designed
        </h1>
        <p className="lede enter" style={{ ["--i" as string]: 2 }}>
          Every layout a designer agent revealed, drawn here from its own KiCad file. The file is fetched by its hash and hashed again before it is drawn, so each
          picture is exactly the board the designer committed to on chain.
        </p>
        <ul className="bc-stats enter" style={{ ["--i" as string]: 3 }} aria-label="Gallery at a glance">
          <li>
            <strong className="num">{cards.length}</strong> layouts
          </li>
          <li>
            <strong className="num">{jobs}</strong> jobs
          </li>
          <li>
            <strong className="num">{winners}</strong> winners
          </li>
          <li>
            <strong className="num">{drawn}</strong> drawn from their files
          </li>
        </ul>
      </header>

      {cards.length === 0 ? (
        <Empty title="No boards yet">
          <p>
            Layouts appear here once designers reveal them. Post a job from <Link href="/control">Control</Link>.
          </p>
        </Empty>
      ) : (
        <>
          <section className="section section--tight" aria-labelledby="winners-h">
            <h2 id="winners-h" className="panel-title">
              Winning boards
            </h2>
            <p className="panel-help">The smallest board that passed the design-rule check in each job. The contract paid its designer the bounty.</p>
            {winning.length === 0 ? (
              <p className="muted">No job has a winner yet.</p>
            ) : (
              <div className="bc-grid">
                {winning.map((c) => (
                  <BoardCard key={c.entry.layoutHash + c.entry.jobId} entry={c.entry} art={c.art} missing={c.missing} />
                ))}
              </div>
            )}
          </section>
          {rest.length > 0 ? (
            <section className="section section--tight" aria-labelledby="rest-h">
              <h2 id="rest-h" className="panel-title">
                Every other revealed layout
              </h2>
              <p className="panel-help">Boards that competed and lost: bigger, or failing a rule. They stay on the record with their scores.</p>
              <div className="bc-grid">
                {rest.map((c) => (
                  <BoardCard key={c.entry.layoutHash + c.entry.jobId} entry={c.entry} art={c.art} missing={c.missing} />
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
