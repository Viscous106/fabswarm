import type { Metadata } from "next";
import { Icon } from "../../components/Icons.tsx";
import { controlsEnabled, publicMode } from "../../lib/control/guard.ts";
import { modeText } from "../../lib/mode.ts";
import { config, guard, loaders } from "../../lib/server.ts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Stack" };

// HLD section 1.1: application code talks to three ports; only adapter files import chain libraries. This build has
// the local adapters. The table says what each later phase swaps in, so the architecture can be read at a glance.
const ADAPTERS = [
  {
    port: "JobBoardPort",
    does: "Posts jobs, locks the bounty, takes commits, reveals and scores, picks the winner, pays or refunds, logs prints.",
    now: "Local job board: services/api (Hono + SQLite). It enforces the three deadlines by the wall clock and moves the bounty on the local ledger.",
    later: "Phase 2: the JobBoard contract on Hedera. Same events, same job view.",
  },
  {
    port: "PaymentsPort",
    does: "Moves HBAR for the bounty (①), the verifier's fee (③), the winner's award (④) and the print (②).",
    now: "Local ledger: integer tinybar balances in the same SQLite database. Payments are 402-shaped, and the buyer pays first.",
    later: "Phase 2: x402 over native HBAR, which settles only after delivery.",
  },
  {
    port: "RegistryPort",
    does: "Names, rules, rate cards and their change history, endpoints, the footprint library hash.",
    now: "Local registry: ENS-style record keys (eth.fabswarm.pcb.ratecard, agent-endpoint[web]) with a versioned history.",
    later: "Phase 3: ENS v2 on Sepolia. The keys are already the ENS keys.",
  },
  {
    port: "Files",
    does: "Drafts, rules, layouts, reports and photos, each stored under the keccak256 of its bytes.",
    now: "Local file store on the API: GET /files/<hash>. Readers re-hash what they fetch, so the store is not trusted.",
    later: "Stays content-addressed in every phase; only where it is hosted changes.",
  },
  {
    port: "Verifier",
    does: "Re-runs the KiCad checks on every layout, with the same rules for everyone, and posts the score.",
    now: "A service that runs the pinned pipeline image offline in Docker. Its report is hashed and published.",
    later: "The same in every phase: the image is pinned in the registry, so anyone can re-run a score.",
  },
  {
    port: "Manufacturer",
    does: "Answers POST /print with a 402 quote built from its published rate card, then prints.",
    now: "Two agents: mill.fabswarm.eth is honest; sim.fabswarm.eth is SIMULATED and charges x1.4 its own card. Printing is simulated.",
    later: "Phase 4: the real mill (pcb2gcode, GRBL). Nothing about quoting changes.",
  },
];

const SAME = [
  "keccak256 hashes and ABI-encoded commitments",
  "tinybar amounts (1 HBAR = 100,000,000)",
  "ENS-style record keys",
  "402-shaped quotes, bound to the job, layout, report and rate-card hash",
  "a versioned rate-card history",
];

// In chain mode these two ports are the chain's; the rest are unchanged.
function adaptersFor(chain: { chainId: number; contract: string } | null) {
  if (chain === null) return ADAPTERS;
  return ADAPTERS.map((a) =>
    a.port === "JobBoardPort"
      ? {
          ...a,
          now: `The JobBoard contract ${chain.contract} on chain ${chain.chainId} (EvmJobBoard). Every agent signs its own transactions; the API only indexes the contract's events and refuses board writes (409 CHAIN_MODE).`,
          later: "Hedera's EVM: the same contract, a different RPC URL and chain id.",
        }
      : a.port === "PaymentsPort"
        ? {
            ...a,
            ...(process.env.PCBX_PAYMENTS === "x402"
              ? {
                  now: `x402 on Hedera testnet (adapter-x402): the buyer signs a HBAR transfer, the seller settles it through the facilitator (the verifier fee after the check, the print before it starts). The bounty and the payout stay on the JobBoard contract (chain ${chain.chainId}).`,
                  later: "More facilitators, and a refund path for a settled print that fails.",
                }
              : {
                  now: `Native transfers on chain ${chain.chainId} with the quote's memo as calldata (ChainPayments); the seller's ChainPaymentVerifier reads the transaction back. Deliberately not x402: the buyer still pays first.`,
                  later: "x402 over native HBAR, which settles only after delivery.",
                }),
          }
        : a,
  );
}

export default async function StackPage() {
  const probe = await guard(() => loaders.chain());
  const chain = probe.down ? null : probe.value;
  const unknown = probe.down; // /health could not be read: say so, do not claim phase 1
  const mode = modeText(unknown ? "unknown" : chain, process.env.PCBX_CHAIN_UNITS, config.ensRoot);
  const adapters = adaptersFor(chain);
  const colHead = unknown ? "Phase 1 defaults (live mode unknown)" : chain === null ? "Active now (phase 1)" : "Active now (chain mode)";
  return (
    <div className="page wrap">
      <header className="page__head">
        <p className="eyebrow enter" style={{ ["--i" as string]: 0 }}>
          Stack
        </p>
        <h1 className="title enter" style={{ ["--i" as string]: 1 }}>
          Three ports, swapped one at a time
        </h1>
        <p className="lede enter" style={{ ["--i" as string]: 2 }}>
          {unknown ? (
            <>
              The API is not reachable, so this site <strong>cannot tell which mode the market runs in</strong>. The table below is what phase 1 uses; the live adapters are unknown until the API answers.
            </>
          ) : chain === null ? (
            <>
              Phase 1 is the whole market with no chain: a <strong>local ledger, local job board and local registry</strong>. Application code only talks to ports, so the later phases swap one adapter each
              and rewrite nothing.
            </>
          ) : (
            <>
              This stack is in <strong>chain mode</strong>: the job board is a contract and payments are chain transfers; the registry and the file store stay on the API. Application code only talks to
              ports, so that is one adapter swapped, nothing rewritten.
            </>
          )}
        </p>
        <div className="demo-note enter" style={{ ["--i" as string]: 3 }}>
          <Icon name="info" />
          <p data-testid="mode">{mode.name}</p>
        </div>
      </header>

      <section className="section" aria-labelledby="adapters-heading">
        <h2 className="heading" id="adapters-heading">
          Adapters active in this build
        </h2>
        <div className="stack" role="table" aria-label="Adapters, now and later">
          <div className="stack__row stack__row--head" role="row">
            <span role="columnheader">Port</span>
            <span role="columnheader">{colHead}</span>
            <span role="columnheader">What later phases change</span>
          </div>
          {adapters.map((a) => (
            <div className="stack__row reveal" role="row" key={a.port}>
              <span role="cell" className="stack__port">
                <strong className="mono">{a.port}</strong>
                <span className="small muted">{a.does}</span>
              </span>
              <span role="cell" data-label={colHead}>
                {a.now}
              </span>
              <span role="cell" data-label="What later phases change">
                {a.later}
              </span>
            </div>
          ))}
        </div>
        <p className="prose">
          Only adapter files import chain libraries. The local adapters keep the final data shapes, so the swap is an adapter, not a migration:
        </p>
        <ul className="stack__same">
          {SAME.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </section>

      <section className="section" aria-labelledby="here-heading">
        <h2 className="heading" id="here-heading">
          This site, right now
        </h2>
        <dl className="spec">
          <div className="spec__row">
            <dt>Reads from</dt>
            <dd className="mono">{config.apiUrl}</dd>
          </div>
          <div className="spec__row">
            <dt>Registry</dt>
            <dd>{config.registry}</dd>
          </div>
          <div className="spec__row">
            <dt>Registry root</dt>
            <dd className="mono">{config.rootName}</dd>
          </div>
          <div className="spec__row">
            <dt>Transaction links</dt>
            <dd>
              {config.explorer.template ? (
                <span>
                  <span className="mono">{config.explorer.template}</span> for chain transactions; local ledger ids (L-7) stay plain text.
                </span>
              ) : (
                <span>
                  {chain ? `none: no explorer is set for chain ${chain.chainId}${chain.chainId === 31337 ? " (a local anvil has none)" : ""}.` : "none: phase 1 ledger ids belong to no public explorer."} Set <code>PCBX_EXPLORER_TX_URL</code> (for example <code>https://hashscan.io/testnet/transaction/{"{tx}"}</code>) and every chain
                  transaction reference on the job and money-flow pages becomes a link.
                </span>
              )}
              {config.explorer.problem ? <span className="verdict--refused"> {config.explorer.problem}.</span> : null}
            </dd>
          </div>
          <div className="spec__row">
            <dt>Control panel</dt>
            <dd>{controlsEnabled(process.env) ? (publicMode(process.env) ? "on, behind an access code (a public site: post, follow, finalize and refund only)" : "on (PCBX_WEB_CONTROLS=1), localhost only") : "off; set PCBX_WEB_CONTROLS=1 to turn it on"}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
