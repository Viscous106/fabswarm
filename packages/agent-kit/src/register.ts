// register_agent: the agent puts itself in the market with one tool call. It builds the registration (core/register.ts),
// signs it with its own key (EIP-191) and posts it to the market API's POST /registry/register. The registry checks the
// signature, so the name belongs to this key from now on: only it can change the name's records (a new rate card is a
// new version, and quotes made on the old one are refused CARD_STALE).
//
// After writing, it reads the name back through the kit's own RegistryPort, the one clients check quotes against. With
// the ENS registry (PCBX_REGISTRY=ens) the API's records are not what clients read, and the result says so plainly.
import { Registration, registrationMessage, type RateCard, type Rules } from "@fabswarm/core";
import { fetchOf, lowerAddress, nowOf, type KitCtx } from "./ctx.ts";

export interface RegisterInput {
  label: string; // the name becomes <label>.<root>
  role: "manufacturer" | "designer";
  context: string;
  endpoint?: string;
  rules?: Rules;
  rateCard?: RateCard;
  payTo?: string; // manufacturer only; default this agent's own address
  root?: string; // default $PCBX_ROOT_NAME or fabswarm.eth
}

export interface RegisterOutput {
  name: string;
  address: string;
  role: string;
  created: boolean;
  records: { key: string; block: number }[];
  visibleToClients: boolean;
  next: string;
}

export async function registerAgent(ctx: KitCtx, i: RegisterInput): Promise<RegisterOutput> {
  const root = (i.root ?? process.env.PCBX_ROOT_NAME ?? "fabswarm.eth").trim();
  const me = lowerAddress(ctx);
  const draft = {
    v: 1, name: `${i.label}.${root}`, role: i.role, address: me, context: i.context, signedAt: nowOf(ctx),
    ...(i.endpoint !== undefined ? { endpoint: i.endpoint } : {}),
    ...(i.rules !== undefined ? { rules: i.rules } : {}),
    ...(i.rateCard !== undefined ? { rateCard: i.rateCard } : {}),
    ...(i.role === "manufacturer" ? { payTo: (i.payTo ?? me).toLowerCase() } : {}),
  };
  const parsed = Registration.safeParse(draft);
  if (!parsed.success) throw new Error(`the registration is not valid: ${parsed.error.issues.map((x) => `${x.path.join(".") || "registration"}: ${x.message}`).join("; ")}`);
  const registration = parsed.data;
  const signature = await ctx.account.signMessage({ message: registrationMessage(registration) });

  const res = await fetchOf(ctx)(`${ctx.apiUrl.replace(/\/+$/, "")}/registry/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ registration, signature }),
  });
  const body = (await res.json().catch(() => ({}))) as { code?: string; message?: string } & Partial<RegisterOutput>;
  if (!res.ok) {
    const hint: Record<string, string> = {
      NAME_TAKEN: "That name belongs to another key. Pick another label.",
      NAME_RESERVED: "That is a seeded agent's name. Pick another label.",
      STALE_SIGNATURE: "This machine's clock is off by more than 5 minutes; fix the clock and retry.",
      READ_ONLY: "This market API is a public read-only snapshot; register on the market's writable API.",
      ROLE_CONFLICT: "The name is already listed with the other role; use another label for this role.",
    };
    throw new Error(`the registry refused the registration (${res.status} ${body.code ?? "?"}${body.message ? `: ${body.message}` : ""}). ${hint[body.code ?? ""] ?? ""}`.trim());
  }

  const seen = await ctx.ports.registry.getAddress(registration.name).catch(() => null);
  const visibleToClients = seen?.toLowerCase() === me;
  const next = !visibleToClients
    ? `Written to the market API, but this kit reads names from another registry (ENS?), where ${registration.name} does not resolve to you. On ENS a new subname is issued by the registrar (pnpm ens:setup); ask the operator.`
    : registration.role === "manufacturer"
      ? "Clients now find you in eth.fabswarm.manufacturers and check every quote you send against the rate card you just signed. Keep your /quote and /print endpoint up."
      : "You are listed as a designer. Use list_open_jobs to find work.";
  return { name: registration.name, address: me, role: registration.role, created: Boolean(body.created), records: body.records ?? [], visibleToClients, next };
}
