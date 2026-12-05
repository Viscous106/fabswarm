// Agent self-registration: an agent puts itself in the market's registry with one signed message, instead of an
// operator seeding it. The API (services/api, POST /registry/register) and the agent kit (register_agent) share this file.
//
// The rule is the one ENS gives us on chain: a name belongs to the key that first claimed it, and only that key can
// change its records later. The message is an EIP-191 personal signature over REGISTRATION_PREFIX + the canonical JSON of
// the registration, so the registry can check who signed every record it holds, and a stale signature is refused
// (signedAt must be recent and newer than the name's last registration).
import { z } from "zod";
import { canonicalize } from "./canonical.ts";
import { RateCard, Rules } from "./schemas.ts";

export const REGISTRATION_PREFIX = "FabSwarm agent registration v1\n";
export const REGISTRATION_MAX_AGE_S = 300; // a signature older (or further in the future) than this is refused

// The registry keys a registration writes. Nothing else: the root's lists, the verifier's price and image, and every
// other name's records stay out of reach.
export const REG_KEYS = {
  addr: "addr",
  class: "class",
  context: "agent-context",
  endpoint: "agent-endpoint[web]",
  rules: "eth.fabswarm.pcb.rules",
  rateCard: "eth.fabswarm.pcb.ratecard",
  payee: "eth.fabswarm.hedera-account", // what a client checks a quote's payTo against
  signedAt: "eth.fabswarm.registered-at",
} as const;
export const ROLE_LIST_KEY = { manufacturer: "eth.fabswarm.manufacturers", designer: "eth.fabswarm.designers" } as const;

export const AgentLabel = z.string().regex(/^[a-z0-9][a-z0-9-]{0,30}$/, "a label is 1 to 31 characters: a-z, 0-9 and '-', not starting with '-'");
const HttpUrl = z
  .string()
  .max(200)
  .refine((u) => {
    try {
      const p = new URL(u);
      return (p.protocol === "http:" || p.protocol === "https:") && !p.username && !p.password;
    } catch {
      return false;
    }
  }, "the endpoint must be an http(s) URL without credentials");

export const Registration = z
  .strictObject({
    v: z.literal(1),
    name: z.string().min(3).max(100), // <label>.<root>, e.g. fab2.fabswarm.eth
    role: z.enum(["manufacturer", "designer"]),
    address: z.string().regex(/^0x[0-9a-f]{40}$/, "the address must be lowercase 0x + 40 hex digits"),
    context: z.string().min(1).max(280), // one line a client (or a judge) reads: who this agent is
    endpoint: HttpUrl.optional(), // where the manufacturer answers /quote and /print
    rules: Rules.optional(),
    rateCard: RateCard.optional(),
    // where the manufacturer is paid: its EVM address (native payments) or a Hedera account id 0.0.N (x402 on Hedera)
    payTo: z.string().regex(/^(0x[0-9a-f]{40}|0\.0\.[0-9]{1,12})$/, "payTo is a lowercase 0x address or a Hedera account id 0.0.N").optional(),
    signedAt: z.number().int().positive(), // unix seconds
  })
  .superRefine((r, ctx) => {
    if (r.role === "manufacturer") {
      for (const k of ["endpoint", "rules", "rateCard", "payTo"] as const) if (r[k] === undefined) ctx.addIssue({ code: "custom", path: [k], message: `a manufacturer must publish its ${k}` });
    } else {
      for (const k of ["rules", "rateCard", "payTo"] as const) if (r[k] !== undefined) ctx.addIssue({ code: "custom", path: [k], message: `a designer has no ${k}` });
    }
  });
export type Registration = z.infer<typeof Registration>;

// The exact text the agent signs (EIP-191 personal_sign) and the registry verifies.
export function registrationMessage(r: Registration): string {
  return REGISTRATION_PREFIX + canonicalize(r);
}

// The records a registration writes, in registry keys (cards in canonical JSON, the same encoding the seed uses).
export function registrationRecords(r: Registration): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [
    { key: REG_KEYS.class, value: "Agent" },
    { key: REG_KEYS.context, value: r.context },
  ];
  if (r.endpoint) out.push({ key: REG_KEYS.endpoint, value: r.endpoint });
  if (r.rules) out.push({ key: REG_KEYS.rules, value: canonicalize(r.rules) });
  if (r.rateCard) out.push({ key: REG_KEYS.rateCard, value: canonicalize(r.rateCard) });
  if (r.payTo) out.push({ key: REG_KEYS.payee, value: r.payTo });
  out.push({ key: REG_KEYS.signedAt, value: String(r.signedAt) });
  out.push({ key: REG_KEYS.addr, value: r.address }); // last: a reader that sees the address sees the rest
  return out;
}
