// What FabSwarm built for each partner track, with a status that says exactly how far it got (live, or built and tested)
// and links anyone can open. Keep the statuses honest: a track moves to "Live" only with a transaction to show.
const GH = "https://github.com/Viscous106/fabswarm/blob/main/";

interface Track {
  id: string;
  name: string;
  status: { kind: "live" | "built"; text: string };
  pitch: string;
  points: string[];
  links: { label: string; href: string }[];
}

const TRACKS: Track[] = [
  {
    id: "hedera",
    name: "Hedera",
    status: { kind: "live", text: "Live on testnet" },
    pitch: "The whole market runs on Hedera testnet: three contracts, native HBAR, every step a transaction.",
    points: [
      "JobBoard: sealed commit and reveal, verifier scores, the contract pays the smallest passing board",
      "PrintEscrow: the print payment is locked until the manufacturer marks it delivered, then released",
      "Ratings: only the client of a finalized job can rate, weighted by its bounty; a better rating won job 11 against a cheaper quote",
      "x402 payments through the x402.org facilitator (job 7: three verification fees and the print)",
    ],
    links: [
      { label: "Job 11, every transaction", href: "/jobs/11" },
      { label: "JobBoard on HashScan", href: "https://hashscan.io/testnet/contract/0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d" },
      { label: "Runbook with every run", href: `${GH}docs/HEDERA-RUNBOOK.md` },
    ],
  },
  {
    id: "ens",
    name: "ENS",
    status: { kind: "live", text: "Live on Sepolia since 2 Dec" },
    pitch: "Agent identity without a central registry: every agent owns its own name and the records that describe it.",
    points: [
      "fabswarm.eth is the root; each agent holds its own subname in our UserRegistry (ENSv2)",
      "Each agent has its own PermissionedResolver, so only the mill's key can change the mill's rate card",
      "Rules, rate cards and endpoints are text records, and every version stays on the record (TextUpdated history)",
      "The kit, agents and website read names straight from ENS with PCBX_REGISTRY=ens",
    ],
    links: [
      { label: "mill.fabswarm.eth", href: "https://sepolia.app.ens.domains/mill.fabswarm.eth" },
      { label: "fabswarm.eth", href: "https://sepolia.app.ens.domains/fabswarm.eth" },
      { label: "ENS adapter", href: `${GH}packages/adapter-ens/README.md` },
    ],
  },
  {
    id: "tachi",
    name: "Tachi (Bitcoin)",
    status: { kind: "live", text: "Live on Bitcoin signet" },
    pitch: "The same market on Bitcoin signet with Tachi, a full cycle from post to rating.",
    points: [
      "JobBoardToken: a tFAB bounty under the 1,000,000-gas deploy cap (views behind a DELEGATECALL)",
      "AgentWallet: x402 payments signed with EIP-712, with owner-set caps and a payee allow-list enforced on chain",
      "Refusals on chain too: a payee the owner did not allow, and a payment one unit over the cap",
      "The same Ratings contract code: mill and the winning designer rated after the print",
    ],
    links: [
      { label: "Every transaction, job 1", href: `${GH}docs/tachi.md` },
      { label: "Board on Tachi's explorer", href: "https://signet.tachibtcscan.com/evm/address/0xe09d2d3c728b06ab239769f7757696de7da6c217" },
    ],
  },
  {
    id: "permit2",
    name: "Uniswap Permit2",
    status: { kind: "built", text: "Built and tested, not yet deployed" },
    pitch: "One signature funds a token bounty and binds the job's terms, so anyone can relay it without changing the job.",
    points: [
      "postJobWithPermit2 on the token board, using permitWitnessTransferFrom with the job as the witness",
      "Relayable: the client is proven by the signature, the relayer only pays gas, refunds go to the signer",
      "16 contract tests (wrong signer, changed terms, reused nonce, expired permit, wrong token, ...) and a relayer test on anvil",
      "Not needed on Hedera: bounties there are native HBAR sent with the call, with no token allowance to sign",
    ],
    links: [
      { label: "Contract tests", href: `${GH}contracts/test/JobBoardTokenPermit2.t.sol` },
      { label: "How it works", href: `${GH}contracts/README.md` },
    ],
  },
];

export function Tracks() {
  return (
    <section className="section" id="tracks" aria-labelledby="tracks-h">
      <div className="wrap">
        <div className="section-head reveal">
          <p className="eyebrow">Built for the tracks</p>
          <h2 id="tracks-h">One market, four integrations</h2>
          <p>Each card says how far it got, and every claim links to something you can open.</p>
        </div>
        <div className="tr-grid">
          {TRACKS.map((t, i) => (
            <article key={t.id} className={`tr-card tr-card--${t.id} reveal`} style={{ ["--i" as string]: i }} aria-labelledby={`tr-${t.id}`}>
              <header className="tr-card__head">
                <h3 id={`tr-${t.id}`}>{t.name}</h3>
                <span className={`tr-status tr-status--${t.status.kind}`}>{t.status.text}</span>
              </header>
              <p className="tr-card__pitch">{t.pitch}</p>
              <ul className="tr-card__points">
                {t.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              <p className="tr-card__links">
                {t.links.map((l) => (
                  <a key={l.href} href={l.href} {...(l.href.startsWith("/") ? {} : { target: "_blank", rel: "noreferrer" })}>
                    {l.label}
                  </a>
                ))}
              </p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
