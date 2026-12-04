// What the registry knows in the fixtures: the HLD's names, their addresses and their agent-context records.
import type { NameRecord } from "../../lib/names.ts";
import { CLIENT, D1, D2, D3, MILL, SIM, VERIFIER } from "./addresses.ts";

export const ROOT = "pcbx.eth";

export const NAME_RECORDS: NameRecord[] = [
  { name: "mill.pcbx.eth", role: "manufacturer", address: MILL, agentContext: "Honest manufacturer: desktop CNC mill" },
  {
    name: "sim.pcbx.eth",
    role: "manufacturer",
    address: SIM,
    agentContext: "SIMULATED manufacturer (demo): publishes a cheaper rate card, then charges x1.4",
  },
  { name: "verifier.pcbx.eth", role: "verifier", address: VERIFIER, agentContext: "Verifier: runs the pinned pipeline image" },
  { name: "d1.pcbx.eth", role: "designer", address: D1, agentContext: "Designer: naive grid" },
  { name: "d2.pcbx.eth", role: "designer", address: D2, agentContext: "Designer: greedy pack" },
  { name: "d3.pcbx.eth", role: "designer", address: D3, agentContext: "Designer: LLM-guided placement" },
];

// The same data as the registry would serve it, for loadNameBook.
export const REGISTRY_TEXT: Record<string, string> = {
  "pcbx.eth|eth.pcbx.manufacturers": JSON.stringify(["mill.pcbx.eth", "sim.pcbx.eth"]),
  "pcbx.eth|eth.pcbx.designers": JSON.stringify(["d1.pcbx.eth", "d2.pcbx.eth", "d3.pcbx.eth"]),
  "mill.pcbx.eth|agent-context": NAME_RECORDS[0]!.agentContext!,
  "sim.pcbx.eth|agent-context": NAME_RECORDS[1]!.agentContext!,
  "verifier.pcbx.eth|agent-context": NAME_RECORDS[2]!.agentContext!,
  "d1.pcbx.eth|agent-context": NAME_RECORDS[3]!.agentContext!,
  "d2.pcbx.eth|agent-context": NAME_RECORDS[4]!.agentContext!,
  "d3.pcbx.eth|agent-context": NAME_RECORDS[5]!.agentContext!,
};

export const REGISTRY_ADDRESS: Record<string, string> = {
  "mill.pcbx.eth": MILL,
  "sim.pcbx.eth": SIM,
  "verifier.pcbx.eth": VERIFIER,
  "d1.pcbx.eth": D1,
  "d2.pcbx.eth": D2,
  "d3.pcbx.eth": D3,
};

export const UNLISTED_CLIENT = CLIENT; // the client has no registry name in phase 1

export const MILL_CARD = { v: 1, base: 50000000, perCm2: 2000000, perHole: 100000, perExtraLayer: 30000000 } as const;
export const SIM_CARD = { v: 1, base: 30000000, perCm2: 1000000, perHole: 50000, perExtraLayer: 30000000 } as const;
// The board all three designers' reports are about (HLD 9.4): 812 mm2, 14 holes, one layer.
export const WINNER_FEATURES = { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 } as const;
