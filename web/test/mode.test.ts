// What the pages say about the market's mode: the unit of an amount follows the chain's units (not "HBAR" everywhere),
// the explorer sentence follows the chain id, and an API whose /health cannot be read is "unknown", never "phase 1".
import { describe, expect, it } from "vitest";
import { createApi, type ChainInfo } from "../lib/api.ts";
import { txKind } from "../lib/format.ts";
import { modeText, probeMode } from "../lib/mode.ts";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const chain = (chainId: number, units?: ChainInfo["units"]): ChainInfo => ({
  mode: "chain", chainId, contract: CONTRACT, ok: true, lagging: null, indexedBlock: 12, head: 12, ...(units !== undefined ? { units } : {}),
});

describe("modeText.footer: the unit of an amount follows the chain's units", () => {
  it("hedera units (reported by /health): HBAR, integer tinybars underneath", () => {
    const f = modeText(chain(296, "hedera")).footer;
    expect(f).toMatch(/Amounts are HBAR/);
    expect(f).toMatch(/tinybars/);
  });
  it("a Hedera chain id is HBAR even when /health does not say (the API enforces hedera units there)", () => {
    for (const id of [295, 296, 297, 298]) expect(modeText(chain(id)).footer).toMatch(/Amounts are HBAR.*tinybars/);
  });
  it("scaled units (the local demo chain): HBAR-sized, integer tinybars underneath, and says it is scaled", () => {
    const f = modeText(chain(31337, "scaled")).footer;
    expect(f).toMatch(/HBAR/);
    expect(f).toMatch(/tinybars/);
    expect(f).toMatch(/scaled/);
  });
  it("native units: ETH and wei, never 'Amounts are HBAR'", () => {
    const t = modeText(chain(31337, "native"));
    expect(t.footer).toMatch(/ETH/);
    expect(t.footer).toMatch(/wei/);
    expect(t.footer).not.toMatch(/HBAR/);
    expect(t.name).not.toMatch(/HBAR/);
    expect(t.control).not.toMatch(/HBAR/);
  });
  it("units the API did not report fall back to the website's own PCBX_CHAIN_UNITS", () => {
    expect(modeText(chain(31337), "native").footer).toMatch(/ETH.*wei/);
    expect(modeText(chain(31337), "scaled").footer).toMatch(/HBAR.*tinybars/);
    expect(modeText(chain(31337), "  HEDERA ").footer).not.toMatch(/ETH/); // case and spaces are tolerated, then it is hbar-denominated
  });
  it("what /health reports wins over the website's variable", () => {
    expect(modeText(chain(31337, "native"), "scaled").footer).toMatch(/ETH/);
  });
  it("a chain whose units nobody said claims neither HBAR nor ETH", () => {
    const f = modeText(chain(31337)).footer;
    expect(f).not.toMatch(/Amounts are HBAR/);
    expect(f).not.toMatch(/ETH/);
    expect(f).toMatch(/units/i);
    expect(modeText(chain(31337), "wei-ish").footer).toBe(f); // a garbage hint is ignored
  });
  it("still names the chain and the contract's role", () => {
    const f = modeText(chain(296, "hedera")).footer;
    expect(f).toMatch(/^Chain mode/);
    expect(f).toContain("296");
  });
});

describe("modeText: phase 1 keeps its wording", () => {
  const t = modeText(null);
  it("says phase 1, local ledger, HBAR", () => {
    expect(t.name).toMatch(/^Phase 1:/);
    expect(t.control).toMatch(/demo ledger funds/);
    expect(t.footer).toMatch(/^Phase 1: .*no chain is involved\. Amounts are HBAR/);
    expect(t.chainId).toBeNull();
    expect(t.contract).toBeNull();
  });
});

describe("modeText('unknown'): the API's /health cannot be read", () => {
  const t = modeText("unknown");
  it("says so in the name, the control line and the footer, and never claims phase 1 or a chain", () => {
    for (const s of [t.name, t.control, t.footer]) {
      expect(s).toMatch(/unknown|not reachable/i);
      expect(s).not.toMatch(/Phase 1/);
      expect(s).not.toMatch(/no chain is involved/);
      expect(s).not.toMatch(/Chain mode/);
    }
    expect(t.footer).toMatch(/^Mode unknown/);
    expect(t.chainId).toBeNull();
    expect(t.contract).toBeNull();
  });
  it("makes no claim about the unit of an amount", () => {
    expect(t.footer).not.toMatch(/Amounts are HBAR/);
    expect(t.footer).not.toMatch(/ETH/);
  });
});

describe("modeText.explorerNone: the sentence after 'none:' on /stack follows the chain id", () => {
  it("phase 1: ledger ids", () => {
    expect(modeText(null).explorerNone).toMatch(/phase 1 ledger ids/);
  });
  it("a local dev chain: a local chain's transactions", () => {
    expect(modeText(chain(31337, "scaled")).explorerNone).toMatch(/local chain's transactions/);
  });
  it("Hedera: not called local, and says Hedera has public explorers", () => {
    for (const id of [295, 296, 297, 298]) {
      const s = modeText(chain(id, "hedera")).explorerNone;
      expect(s).not.toMatch(/local/i);
      expect(s).toMatch(/Hedera/);
      expect(s).toMatch(/public explorers/);
    }
  });
  it("any other chain: neither local nor Hedera", () => {
    const s = modeText(chain(11155111, "native")).explorerNone;
    expect(s).not.toMatch(/local|Hedera/i);
    expect(s).toContain("11155111");
  });
  it("unknown mode: says the API is not reachable", () => {
    expect(modeText("unknown").explorerNone).toMatch(/not reachable/);
  });
});

describe("probeMode: an unreadable /health is 'unknown', a readable phase-1 one is null", () => {
  it("a failing read is unknown", async () => {
    expect(await probeMode(async () => Promise.reject(new Error("ECONNREFUSED")))).toBe("unknown");
  });
  it("a phase-1 answer stays null and a chain answer passes through", async () => {
    expect(await probeMode(async () => null)).toBeNull();
    const c = chain(296, "hedera");
    expect(await probeMode(async () => c)).toBe(c);
  });
  it("end to end: an API that is down gives the unknown footer, not the phase-1 one", async () => {
    const api = createApi({ apiUrl: "http://api.test" }, (async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch);
    const footer = modeText(await probeMode(() => api.chain())).footer;
    expect(footer).toMatch(/^Mode unknown/);
    expect(footer).not.toMatch(/Phase 1/);
  });
});

describe("api.chain(): the units /health reports", () => {
  const apiFor = (body: unknown) => createApi({ apiUrl: "http://api.test" }, (async () => Response.json(body)) as typeof fetch);
  const base = { ok: true, mode: "chain", chainId: 31337, contract: CONTRACT, indexedBlock: 1, head: 1 };
  it("passes native, hedera and scaled through", async () => {
    for (const u of ["native", "hedera", "scaled"]) expect(await apiFor({ ...base, units: u }).chain()).toMatchObject({ units: u });
  });
  it("leaves anything else out (units stay unknown)", async () => {
    expect((await apiFor({ ...base, units: "wei" }).chain())?.units ?? null).toBeNull();
    expect((await apiFor(base).chain())?.units ?? null).toBeNull();
  });
});

describe("txKind: a 0x hash is a chain transaction, a phase-1 id is a ledger id", () => {
  it("labels each", () => {
    expect(txKind(`0x${"ab".repeat(32)}`)).toBe("chain tx");
    expect(txKind("L-7")).toBe("ledger tx");
    expect(txKind("0x12")).toBe("ledger tx");
  });
});

describe("modeText: where the registry is read from", () => {
  it("with the registry on ENS, chain mode and phase 1 name ENS and its root, never 'the registry ... on the API'", () => {
    const onChain = modeText(chain(296, "hedera"), null, "fabswarm.eth");
    expect(onChain.footer).toMatch(/read from ENS on Sepolia \(fabswarm\.eth\), and the files are on the API/);
    expect(onChain.footer).not.toMatch(/registry and the files are on the API/);
    const local = modeText(null, null, "fabswarm.eth");
    expect(local.footer).toMatch(/ENS on Sepolia \(fabswarm\.eth\)/);
    expect(local.footer).not.toMatch(/registry are local/);
    expect(local.name).toMatch(/ENS on Sepolia \(fabswarm\.eth\)/);
  });
  it("without ENS the API registry sentences are unchanged", () => {
    expect(modeText(chain(296, "hedera")).footer).toMatch(/the registry and the files are on the API/);
    expect(modeText(null, null, null).footer).toMatch(/the job board, the ledger and the registry are local/);
  });
});
