// What the registry knows in the fixtures: the HLD's names, their addresses and their agent-context records.
import type { NameRecord } from "../../lib/names.ts";
import { CLIENT, D1, D2, D3, MILL, SIM, VERIFIER } from "./addresses.ts";

export const ROOT = "fabswarm.eth";

export const NAME_RECORDS: NameRecord[] = [
  { name: "mill.fabswarm.eth", role: "manufacturer", address: MILL, agentContext: "Honest manufacturer: desktop CNC mill" },
  {
    name: "sim.fabswarm.eth",
    role: "manufacturer",
    address: SIM,
    agentContext: "SIMULATED manufacturer (demo): publishes a cheaper rate card, then charges x1.4",
  },
  { name: "verifier.fabswarm.eth", role: "verifier", address: VERIFIER, agentContext: "Verifier: runs the pinned pipeline image" },
  { name: "d1.fabswarm.eth", role: "designer", address: D1, agentContext: "Designer: naive grid" },
  { name: "d2.fabswarm.eth", role: "designer", address: D2, agentContext: "Designer: greedy pack" },
  { name: "d3.fabswarm.eth", role: "designer", address: D3, agentContext: "Designer: LLM-guided placement" },
];

// The same data as the registry would serve it, for loadNameBook.
export const REGISTRY_TEXT: Record<string, string> = {
  "fabswarm.eth|eth.fabswarm.manufacturers": JSON.stringify(["mill.fabswarm.eth", "sim.fabswarm.eth"]),
  "fabswarm.eth|eth.fabswarm.designers": JSON.stringify(["d1.fabswarm.eth", "d2.fabswarm.eth", "d3.fabswarm.eth"]),
  "mill.fabswarm.eth|agent-context": NAME_RECORDS[0]!.agentContext!,
  "sim.fabswarm.eth|agent-context": NAME_RECORDS[1]!.agentContext!,
  "verifier.fabswarm.eth|agent-context": NAME_RECORDS[2]!.agentContext!,
  "d1.fabswarm.eth|agent-context": NAME_RECORDS[3]!.agentContext!,
  "d2.fabswarm.eth|agent-context": NAME_RECORDS[4]!.agentContext!,
  "d3.fabswarm.eth|agent-context": NAME_RECORDS[5]!.agentContext!,
};

export const REGISTRY_ADDRESS: Record<string, string> = {
  "mill.fabswarm.eth": MILL,
  "sim.fabswarm.eth": SIM,
  "verifier.fabswarm.eth": VERIFIER,
  "d1.fabswarm.eth": D1,
  "d2.fabswarm.eth": D2,
  "d3.fabswarm.eth": D3,
};

export const UNLISTED_CLIENT = CLIENT; // the client has no registry name in phase 1

export const MILL_CARD = { v: 1, base: 50000000, perCm2: 2000000, perHole: 100000, perExtraLayer: 30000000 } as const;
export const SIM_CARD = { v: 1, base: 30000000, perCm2: 1000000, perHole: 50000, perExtraLayer: 30000000 } as const;
// The board all three designers' reports are about (HLD 9.4): 812 mm2, 14 holes, one layer.
export const WINNER_FEATURES = { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 } as const;
