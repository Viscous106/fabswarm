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
  const down = services.filter((s) => !s.up && !s.catchingUp).length;
  return (
    <section className="section" aria-labelledby="health-heading">
      <div className="section__head">
        <h2 className="heading" id="health-heading">
          Services
        </h2>
        <p className="muted small">{down === 0 ? (waiting === 0 ? "Everything answers." : "The API's indexer is catching up with the chain; it answers again in a moment.") : `${down} of ${services.length} not answering. Start the demo stack: make demo (or make demo-chain).`}</p>
      </div>
      <ul className="ctl-services">
        {services.map((s) => (
          <li key={s.id} className={`ctl-service ctl-service--${s.up ? "up" : s.catchingUp ? "wait" : "down"}`}>
            <span className="ctl-service__dot" aria-hidden="true" />
            <span className="ctl-service__name">
              {s.label}
              {s.simulated ? <> <SimulatedBadge /></> : null}
            </span>
            <span className="ctl-service__state">{s.up ? "up" : s.catchingUp ? "catching up" : "down"}</span>
            <span className="ctl-service__detail small muted" title={s.url ?? undefined}>
              {port(s.url) ? `:${port(s.url)} ` : ""}
              {s.up ? (s.ms !== null ? `${s.ms} ms` : "") : s.detail}
              {s.note ? ` (${s.note})` : ""}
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
