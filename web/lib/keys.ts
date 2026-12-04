// The registry's record keys and the HLD's fixed names. These are the same strings ENS will use in phase 3
// (docs/HLD.md section 8), so nothing here changes when the registry becomes ENS.
export const RECORD = {
  manufacturers: "eth.fabswarm.manufacturers",
  designers: "eth.fabswarm.designers",
  rules: "eth.fabswarm.pcb.rules",
  rateCard: "eth.fabswarm.pcb.ratecard",
  hederaAccount: "eth.fabswarm.hedera-account",
  verifierPrice: "eth.fabswarm.verifier.price",
  verifierImage: "eth.fabswarm.verifier.image",
  agentContext: "agent-context",
  endpoint: "agent-endpoint[web]",
  class: "class",
  url: "url",
  description: "description",
} as const;

// The project's parent name; the verifier is always verifier.<root> (HLD section 8).
export const DEFAULT_ROOT_NAME = "fabswarm.eth";
export const verifierName = (root: string): string => `verifier.${root}`;

// The image the phase-1 plan builds (task H1). Only a fallback: the verifier's own record wins.
export const DEFAULT_PIPELINE_IMAGE = "fabswarm-pipeline:dev";
