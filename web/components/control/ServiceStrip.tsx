import { SimulatedBadge } from "../Badge.tsx";
import { formatUtc } from "../../lib/format.ts";
import type { DesignerSeen, ServiceStatus } from "../../lib/control/health.ts";

const port = (url: string | null) => {
  if (!url) return null;
  try {
    return new URL(url).port || null;
  } catch {
    return null;
  }
};

const ago = (s: number | null) => (s === null ? "" : s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`);

// Which parts of the stack answer right now. The words "up" and "down" carry the state; the dot only repeats it.
export function ServiceStrip({ services, designers }: { services: ServiceStatus[]; designers: DesignerSeen[] }) {
  const waiting = services.filter((s) => !s.up && s.catchingUp).length;
  const away = services.filter((s) => s.elsewhere).length;
  const down = services.filter((s) => !s.up && !s.catchingUp && !s.elsewhere).length;
  const nowSec = Math.floor(Date.now() / 1000);
  return (
    <section className="section" aria-labelledby="health-heading">
      <div className="section__head">
        <h2 className="heading" id="health-heading">
          Services
        </h2>
        <p className="muted small">
          {down === 0 ? (waiting === 0 ? (away === 0 ? "Everything answers." : "Everything this website can reach answers.") : "The API's indexer is catching up with the chain; it answers again in a moment.") : `${down} of ${services.length} not answering. Start the demo stack: make demo (or make demo-chain).`}
          {away > 0 ? ` ${away === 1 ? "One agent runs" : `${away} agents run`} on the team's own machine, out of this website's reach: each shows its last activity on the board instead.` : ""}
        </p>
      </div>
      <ul className="ctl-services">
        {services.map((s) => (
          <li key={s.id} className={`ctl-service ctl-service--${s.up ? "up" : s.catchingUp ? "wait" : s.elsewhere ? "away" : "down"}`}>
            <span className="ctl-service__dot" aria-hidden="true" />
            <span className="ctl-service__name">
              {s.label}
              {s.simulated ? <> <SimulatedBadge /></> : null}
            </span>
            <span className="ctl-service__state">{s.up ? "up" : s.catchingUp ? "catching up" : s.elsewhere ? "off-site" : "down"}</span>
            <span className="ctl-service__detail small muted" title={s.url ?? undefined}>
              {s.elsewhere ? (
                s.seen ? (
                  <span title={`${formatUtc(s.seen.at, true)} UTC`}>
                    last {s.seen.what} on job {s.seen.jobId}, {ago(Math.max(0, nowSec - s.seen.at))}
                  </span>
                ) : (
                  "runs on the team's machine; not seen on the board yet"
                )
              ) : (
                <>
                  {port(s.url) ? `:${port(s.url)} ` : ""}
                  {s.up ? (s.ms !== null ? `${s.ms} ms` : "") : s.detail}
                  {s.note ? ` (${s.note})` : ""}
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      <p className="small muted ctl-designers-line">
        Designers have no port; they show up by what they do on the board:{" "}
        {designers.length === 0
          ? "none are listed in the registry."
          : designers.map((d, i) => (
              <span key={d.name}>
                {i > 0 ? "; " : ""}
                <span className="mono">{d.name}</span>{" "}
                {d.lastType ? (
                  <span title={d.lastAt ? `${formatUtc(d.lastAt, true)} UTC` : undefined}>
                    {d.lastType.toLowerCase()} on job {d.lastJobId}, {ago(d.ageSeconds)}
                  </span>
                ) : (
                  <span>not seen yet</span>
                )}
              </span>
            ))}
        .
      </p>
    </section>
  );
}
