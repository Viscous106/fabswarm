// The registry's record keys and the HLD's fixed names. These are the same strings ENS will use in phase 3
// (docs/HLD.md section 8), so nothing here changes when the registry becomes ENS.
export const RECORD = {
  manufacturers: "eth.pcbx.manufacturers",
  designers: "eth.pcbx.designers",
  rules: "eth.pcbx.pcb.rules",
  rateCard: "eth.pcbx.pcb.ratecard",
  hederaAccount: "eth.pcbx.hedera-account",
  verifierPrice: "eth.pcbx.verifier.price",
  verifierImage: "eth.pcbx.verifier.image",
  agentContext: "agent-context",
  endpoint: "agent-endpoint[web]",
  class: "class",
  url: "url",
  description: "description",
} as const;

// The project's parent name; the verifier is always verifier.<root> (HLD section 8).
export const DEFAULT_ROOT_NAME = "pcbx.eth";
export const verifierName = (root: string): string => `verifier.${root}`;

// The image the phase-1 plan builds (task H1). Only a fallback: the verifier's own record wins.
export const DEFAULT_PIPELINE_IMAGE = "pcbx-pipeline:dev";
