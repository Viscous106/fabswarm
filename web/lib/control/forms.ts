// The "Post a job" form, validated against the kit's budget before anything is sent. The kit's own guard still has
// the last word (and its message is shown as it comes); this only saves the owner a round trip for the obvious cases.
import type { Policy } from "@fabswarm/agent-kit";
import { DEFAULT_ORDER, Order } from "@fabswarm/core";
import { formatHbar } from "../money.ts";
import { PRESETS } from "./presets.ts";

// "2.5" -> 250000000. Exact decimal arithmetic, at most 8 decimals, no sign, no exponent.
export function hbarToTinybars(input: string): number | null {
  const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec(input.trim());
  if (!m) return null;
  const tiny = BigInt(m[1]!) * 100_000_000n + BigInt((m[2] ?? "").padEnd(8, "0") || "0");
  return tiny <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(tiny) : null;
}

export interface PostForm {
  preset: string;
  bountyTinybar: number;
  windowMinutes: number;
  order: Order; // the order form, as on a fab's quote page; DEFAULT_ORDER when the fields are absent
}

export type FieldErrors = Partial<Record<"preset" | "bountyHbar" | "windowMinutes" | "order", string>>;
export type ParsedForm = { ok: true; value: PostForm } | { ok: false; errors: FieldErrors };

export const MAX_WINDOW_MINUTES = 60;

export interface FormContext {
  policy: Policy;
  spentToday: number; // tinybars
  library?: string;
}

export function parsePostForm(fields: Record<string, string | undefined>, ctx: FormContext): ParsedForm {
  const errors: FieldErrors = {};
  const preset = (fields.preset ?? "").trim();
  if (!PRESETS.some((p) => p.id === preset)) errors.preset = "Choose one of the drafts.";

  const bounty = hbarToTinybars(fields.bountyHbar ?? "");
  if (bounty === null || bounty <= 0) {
    errors.bountyHbar = "Enter an amount above 0, with at most 8 decimals.";
  } else if (bounty > ctx.policy.maxBounty) {
    errors.bountyHbar = `Over the kit's bounty limit of ${formatHbar(ctx.policy.maxBounty)} HBAR.`;
  } else if (ctx.spentToday + bounty > ctx.policy.maxPerDay) {
    errors.bountyHbar = `Would take today's spending (${formatHbar(ctx.spentToday)} HBAR) over the daily limit of ${formatHbar(ctx.policy.maxPerDay)} HBAR.`;
  }

  const raw = (fields.windowMinutes ?? "").trim();
  const minutes = /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_WINDOW_MINUTES) {
    errors.windowMinutes = `Enter a whole number of minutes, from 1 to ${MAX_WINDOW_MINUTES}.`;
  }

  // The order: each field optional (a missing one keeps the default), every value checked by core's own schema.
  const pick = (k: keyof Order) => (fields[k] ?? "").trim();
  const num = (k: keyof Order, d: number) => (pick(k) === "" ? d : /^\d{1,6}$/.test(pick(k)) ? Number(pick(k)) : NaN);
  const parsed = Order.safeParse({
    qty: num("qty", DEFAULT_ORDER.qty),
    thickness: num("thickness", DEFAULT_ORDER.thickness),
    copper: num("copper", DEFAULT_ORDER.copper),
    finish: pick("finish") || DEFAULT_ORDER.finish,
    mask: pick("mask") || DEFAULT_ORDER.mask,
  });
  if (!parsed.success) errors.order = `Not a valid order: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message.toLowerCase()}`).join("; ")}.`;

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { preset, bountyTinybar: bounty!, windowMinutes: minutes, order: parsed.data! } };
}
