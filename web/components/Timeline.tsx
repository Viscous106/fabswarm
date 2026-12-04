import Link from "next/link";
import { formatUtc, txKind } from "../lib/format.ts";
import type { Proof, TimelineStep } from "../lib/timeline.ts";
import { CodeBlock } from "./CodeBlock.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { Hash } from "./Hash.tsx";
import { Hbar } from "./Hbar.tsx";
import { PartyName } from "./PartyName.tsx";
import { txHref } from "../lib/server.ts";

function ProofView({ proof }: { proof: Proof }) {
  if (proof.kind === "hash") {
    return (
      <span className="proof">
        <span className="proof__kind">{proof.label ?? "hash"}</span>
        <Hash value={proof.value} file={proof.file} />
      </span>
    );
  }
  if (proof.kind === "ledgerTx") {
    const explorer = txHref(proof.value);
    return (
      <span className="proof">
        <span className="proof__kind">{txKind(proof.value)}</span>
        <Link className="proof__tx" href={`/flow#${encodeURIComponent(proof.value)}`}>
          {proof.value}
        </Link>
        <CopyButton text={proof.value} label={`Copy ${txKind(proof.value) === "chain tx" ? "chain" : "ledger"} transaction ${proof.value}`} />
        {explorer ? (
          <a className="proof__explorer" href={explorer} target="_blank" rel="noreferrer noopener">
            explorer<span className="sr-only"> for {proof.value}</span>
          </a>
        ) : null}
      </span>
    );
  }
  return (
    <details className="verify">
      <summary>Verify it yourself</summary>
      <CodeBlock code={proof.value} title="re-run this score" copyLabel="Copy the verify command" />
    </details>
  );
}

// One job, step by step: a copper trace with a pad at every step, and under each step the proof for it.
export function Timeline({ steps }: { steps: TimelineStep[] }) {
  return (
    <ol className="trace" aria-label="Job timeline">
      {steps.map((s) => {
        const command = s.also.filter((p) => p.kind === "command");
        const proofs = [s.proof, ...s.also.filter((p) => p.kind !== "command")].filter((p): p is Proof => p !== null);
        return (
          <li key={s.seq} id={`step-${s.seq}`} className={`step step--${s.kind}${s.tone === "bad" ? " step--bad" : ""}`}>
            <time className="step__time num" dateTime={new Date(s.at * 1000).toISOString()} title={`${formatUtc(s.at, true)} UTC`}>
              {formatUtc(s.at)}
            </time>
            <div className="step__rail" aria-hidden="true">
              <span className="step__pad" />
            </div>
            <div className="step__body">
              <div className="step__line">
                <span className="step__label">{s.label}</span>
                {s.mark ? <span className="mark" title={`flow ${s.mark}`}>{s.mark}</span> : null}
                {s.actor ? <PartyName party={s.actor} /> : null}
                {s.to ? (
                  <>
                    <span className="ledger__arrow" aria-label="to">
                      →
                    </span>
                    <PartyName party={s.to} />
                  </>
                ) : null}
                {s.amount !== null ? <Hbar tinybars={s.amount} /> : null}
              </div>
              {s.detail ? (
                <p className="step__detail">
                  {s.detail}
                  {s.kind === "quote" ? (
                    <>
                      {" "}
                      <a href={`#quote-${s.seq}`}>see the receipt</a>
                    </>
                  ) : null}
                </p>
              ) : null}
              {proofs.length > 0 ? (
                <div className="step__proofs">
                  {proofs.map((p, i) => (
                    <ProofView key={`${p.kind}-${p.value}-${i}`} proof={p} />
                  ))}
                </div>
              ) : null}
              {command.map((p) => (
                <ProofView key={p.value} proof={p} />
              ))}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
