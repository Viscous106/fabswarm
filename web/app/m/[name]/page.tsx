import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SimulatedBadge } from "../../../components/Badge.tsx";
import { CodeBlock } from "../../../components/CodeBlock.tsx";
import { ApiDown } from "../../../components/Empty.tsx";
import { Hash } from "../../../components/Hash.tsx";
import { Hbar } from "../../../components/Hbar.tsx";
import { formatUtc } from "../../../lib/format.ts";
import { cardChanges, describePriceList, describeRateCard, describeRules, rateCardHash } from "../../../lib/registry.ts";
import { PriceList } from "../../../components/PriceList.tsx";
import { config, guard, loaders } from "../../../lib/server.ts";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ name: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { name } = await params;
  return { title: decodeURIComponent(name) };
}

const FIELD_LABEL: Record<string, string> = { base: "base", perCm2: "area, per cm²", perHole: "per hole", perExtraLayer: "per extra layer" };
const fieldLabel = (f: string): string => FIELD_LABEL[f] ?? f.replace(/\./g, " › ");

export default async function NamePage({ params }: Props) {
  const name = decodeURIComponent((await params).name);
  const r = await guard(() => loaders.loadName(name));
  if (r.down) {
    return (
      <div className="page wrap">
        <ApiDown apiUrl={config.apiUrl} problem={r.problem} />
      </div>
    );
  }
  if (r.value === null) notFound();
  const p = r.value;
  const history = [...p.history].reverse(); // newest first
  const newest = p.history.at(-1)?.block;

  return (
    <div className="page wrap">
      <header className="page__head">
        <Link className="backlink" href="/">
          All jobs
        </Link>
        <p className="eyebrow enter" style={{ ["--i" as string]: 0 }}>
          {p.party.role ?? "Registry name"}
        </p>
        <div className="person name-card enter" style={{ ["--i" as string]: 1 }}>
          <div className={p.party.simulated ? "monogram monogram--sim" : "monogram"} aria-hidden="true">
            {p.name.slice(0, 2)}
          </div>
          <div>
            <div className="titlerow">
              <h1 className="title">{p.name}</h1>
              {p.party.simulated ? <SimulatedBadge /> : null}
            </div>
            {p.context ? <p className="lede">{p.context}</p> : null}
          </div>
        </div>
      </header>

      <section className="section" aria-labelledby="records-heading">
        <h2 className="heading" id="records-heading">
          Records
        </h2>
        <dl className="spec">
          <div className="spec__row">
            <dt>Role</dt>
            <dd>{p.party.role ?? "not in the registry's lists"}</dd>
            <span />
          </div>
          {p.class ? (
            <div className="spec__row">
              <dt>Class</dt>
              <dd>{p.class}</dd>
              <span />
            </div>
          ) : null}
          <div className="spec__row">
            <dt>Address</dt>
            <dd className="mono">{p.address ?? "not set"}</dd>
            <span />
          </div>
          {p.hederaAccount ? (
            <div className="spec__row">
              <dt>Pays to</dt>
              <dd className="mono">{p.hederaAccount}</dd>
              <span />
            </div>
          ) : null}
          <div className="spec__row">
            <dt>Endpoint</dt>
            <dd>
              {p.endpoint ? (
                <a href={p.endpoint} target="_blank" rel="noreferrer">
                  {p.endpoint}
                </a>
              ) : (
                <span className="muted">none published</span>
              )}
            </dd>
            <span />
          </div>
          {p.description ? (
            <div className="spec__row">
              <dt>Description</dt>
              <dd>{p.description}</dd>
              <span />
            </div>
          ) : null}
        </dl>
      </section>

      {p.verifier ? (
        <section className="section" aria-labelledby="verifier-heading">
          <h2 className="heading" id="verifier-heading">
            Verifier
          </h2>
          <dl className="spec">
            {p.verifier.price !== null ? (
              <div className="spec__row">
                <dt>Fee per official check</dt>
                <dd>
                  <Hbar tinybars={p.verifier.price} />
                </dd>
                <span className="spec__unit">{p.verifier.price} tinybars</span>
              </div>
            ) : null}
            {p.verifier.image !== null ? (
              <div className="spec__row">
                <dt>Pinned image</dt>
                <dd className="mono">{p.verifier.image}</dd>
                <span />
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}

      <div className="split">
      {p.rulesRaw !== null ? (
        <section className="section" aria-labelledby="rules-heading">
          <h2 className="heading" id="rules-heading">
            Rules
          </h2>
          <p className="prose muted">What this machine can make. The job&apos;s rules are the strictest of every listed manufacturer&apos;s.</p>
          {p.rules ? (
            <dl className="spec">
              {describeRules(p.rules).map((row) => (
                <div className="spec__row" key={row.key}>
                  <dt>{row.label}</dt>
                  <dd className="num">{row.value}</dd>
                  <span />
                </div>
              ))}
            </dl>
          ) : (
            <>
              <p className="verdict--refused">This record is not a valid v1 rules object. Raw value:</p>
              <CodeBlock code={p.rulesRaw} title="eth.fabswarm.pcb.rules" />
            </>
          )}
        </section>
      ) : null}

      {p.cardRaw !== null ? (
        <section className="section" aria-labelledby="card-heading">
          <h2 className="heading" id="card-heading">
            Rate card
          </h2>
          {p.card?.v === 2 ? (
            <p className="prose muted">
              Priced the way a PCB fab prices an order. The special price applies when the board, the quantity and every option qualify; otherwise an engineering
              fee plus the board area times the quantity, at the rate for that quantity. Then each option&apos;s fee. A quote must equal this, for the job&apos;s own order.
            </p>
          ) : (
            <p className="prose muted">
              A quote must equal this card applied to the measured board: <span className="mono">base + ceil(area mm² × per cm² ÷ 100) + holes × per hole + (layers − 1) × per extra layer</span>.
            </p>
          )}
          {p.card?.v === 2 ? (
            <>
              <PriceList list={describePriceList(p.card)} />
              {p.cardHash ? (
                <p className="small">
                  Card hash, the <span className="mono">rateCardHash</span> a quote carries (keccak256 of the canonical JSON): <Hash value={p.cardHash} label="rate card hash" />
                </p>
              ) : null}
            </>
          ) : p.card ? (
            <>
              <dl className="spec">
                {describeRateCard(p.card).map((row) => (
                  <div className="spec__row" key={row.key}>
                    <dt>{row.label}</dt>
                    <dd>
                      <span className="hbar">{row.hbar}</span> <span className="spec__unit">HBAR {row.unit}</span>
                    </dd>
                    <span className="spec__unit num">{row.tinybars} tinybars</span>
                  </div>
                ))}
              </dl>
              {p.cardHash ? (
                <p className="small">
                  Card hash, the <span className="mono">rateCardHash</span> a quote carries (keccak256 of the canonical JSON): <Hash value={p.cardHash} label="rate card hash" />
                </p>
              ) : null}
            </>
          ) : (
            <>
              <p className="verdict--refused">This record is not a valid rate card, so no quote can be checked against it. Raw value:</p>
              <CodeBlock code={p.cardRaw} title="eth.fabswarm.pcb.ratecard" />
            </>
          )}
        </section>
      ) : null}

      </div>

      {history.length > 0 ? (
        <section className="section" aria-labelledby="history-heading">
          <h2 className="heading" id="history-heading">
            Rate-card history
          </h2>
          <p className="prose muted">
            Every version this name has published, newest first. A manufacturer can change its card, but only in the open.
            {config.ensRegistry
              ? " Read from ENS on Sepolia: each version is a TextUpdated log on the resolver this manufacturer alone controls, and a quote must name the block of the current one."
              : " Phase 1: the API's local registry numbers the versions 1, 2, ...; on ENS these become Sepolia blocks."}
          </p>
          <ol className="history">
            {history.map((h, i) => {
              const before = history[i + 1]?.card ?? null;
              const changes = h.card ? cardChanges(before, h.card) : [];
              return (
                <li className="history__row" key={h.block}>
                  <span className="history__block">
                    {config.ensRegistry ? (
                      <a href={`https://sepolia.etherscan.io/block/${h.block}`} target="_blank" rel="noreferrer noopener">
                        Sepolia block {h.block}
                        <span className="sr-only"> (opens Etherscan)</span>
                      </a>
                    ) : (
                      <>block {h.block}</>
                    )}
                  </span>
                  <div className="history__changes">
                    <p>
                      {h.block === newest ? <strong>current</strong> : null}
                      {h.block === newest ? " " : ""}
                      {h.card === null ? (
                        <span className="verdict--refused">not a valid rate card</span>
                      ) : before === null && i === history.length - 1 ? (
                        <span className="muted">first published</span>
                      ) : changes.length === 0 ? (
                        <span className="muted">unchanged</span>
                      ) : null}
                    </p>
                    {changes.map((c) => (
                      <p className="change num" key={c.field}>
                        {fieldLabel(c.field)}: {c.from} to {c.to}
                      </p>
                    ))}
                    <p className="mono muted" style={{ overflowWrap: "anywhere" }}>
                      {h.raw}
                    </p>
                    {h.card ? <Hash value={rateCardHash(h.card)} label="rate card hash" /> : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}

      {p.quotes.length > 0 ? (
        <section className="section" aria-labelledby="quotes-heading">
          <h2 className="heading" id="quotes-heading">
            Quotes checked
          </h2>
          <ul className="quotelist">
            {p.quotes.map((q) => (
              <li className="quotelist__row" key={q.seq}>
                <Link href={`/jobs/${q.jobId}#quote-${q.seq}`}>Job {q.jobId}</Link>
                <span>
                  {q.entry.ok ? <span className="verdict--paid">accepted</span> : <span className="verdict--refused">REFUSED, no payment</span>} quoted{" "}
                  {/^(0|[1-9][0-9]*)$/.test(q.entry.amount) ? <Hbar tinybars={q.entry.amount} strike={!q.entry.ok} /> : <span className="mono">{q.entry.amount}</span>}, card says{" "}
                  <Hbar tinybars={q.entry.expected} />
                </span>
                <span className="small muted num">{formatUtc(q.entry.ts)} UTC</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
