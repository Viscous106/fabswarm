// The "Post a job" form, validated against the kit's budget before anything is sent. The kit's own guard still has
// the last word (and its message is shown as it comes); this only saves the owner a round trip for the obvious cases.
import type { Policy } from "@fabswarm/agent-kit";
import { DEFAULT_ORDER, Draft, Order } from "@fabswarm/core";
import { formatHbar } from "../money.ts";
import { PRESETS } from "./presets.ts";

// "2.5" -> 250000000. Exact decimal arithmetic, at most 8 decimals, no sign, no exponent.
export function hbarToTinybars(input: string): number | null {
  const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec(input.trim());
  if (!m) return null;
  const tiny = BigInt(m[1]!) * 100_000_000n + BigInt((m[2] ?? "").padEnd(8, "0") || "0");
  return tiny <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(tiny) : null;
}

// The board spec the owner declares for the job (the draft's `limits`, hundredths of a mm). Every key is present only
// when the owner set it: a blank input leaves the key out, so an untouched form changes nothing in the draft.
export type SpecOverrides = Partial<Pick<Draft["limits"], "layers" | "minTrack" | "minClearance" | "minDrill" | "maxWidth" | "maxHeight">>;

export interface PostForm {
  preset: string;
  bountyTinybar: number;
  windowMinutes: number;
  order: Order; // the order form, as on a fab's quote page; DEFAULT_ORDER when the fields are absent
  spec?: SpecOverrides; // present only when the owner set at least one board spec or size input
}

export type FieldErrors = Partial<Record<"preset" | "bountyHbar" | "windowMinutes" | "order" | "spec", string>>;

// What the "Board spec" selects offer (the form validates against the same lists). Hundredths of a mm; "" (not listed)
// means "the strictest of the listed manufacturers".
export const SPEC_LAYERS = [1, 2] as const;
export const SPEC_TRACKS = [10, 13, 15, 20, 40] as const; // sets both the minimum track width and the minimum spacing
export const SPEC_DRILLS = [15, 20, 25, 30, 80] as const;
export const MAX_SIZE_MM = 1000;

// "60" or "60.5" (mm) -> 6000 or 6050 hundredths; null when it is not a positive number with at most 2 decimals.
export function mmToHundredths(input: string): number | null {
  const m = /^(\d{1,4})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!m) return null;
  const h = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return h >= 1 && h <= MAX_SIZE_MM * 100 ? h : null;
}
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
  // The optional fields (silkscreen here) are left OUT when blank, never set to undefined: that keeps the draft's bytes.
  const parsed = Order.safeParse({
    qty: num("qty", DEFAULT_ORDER.qty),
    thickness: num("thickness", DEFAULT_ORDER.thickness),
    copper: num("copper", DEFAULT_ORDER.copper),
    finish: pick("finish") || DEFAULT_ORDER.finish,
    mask: pick("mask") || DEFAULT_ORDER.mask,
    ...(pick("silk") === "" ? {} : { silk: pick("silk") }),
  });
  if (!parsed.success) errors.order = `Not a valid order: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message.toLowerCase()}`).join("; ")}.`;

  const spec = parseSpec(fields);
  if (typeof spec === "string") errors.spec = spec;
  else {
    // A size equal to the draft's own limit is no override: the form shows those, so an untouched form sets nothing.
    const own = PRESETS.find((p) => p.id === preset)?.limits;
    for (const k of ["maxWidth", "maxHeight"] as const) if (own && spec[k] === own[k]) delete spec[k];
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { preset, bountyTinybar: bounty!, windowMinutes: minutes, order: parsed.data!, ...(typeof spec === "object" && Object.keys(spec).length > 0 ? { spec } : {}) },
  };
}

// The board spec: layers, minimum track/spacing, minimum hole, maximum width and height. A blank input is left out;
// each value must be one the form offers (sizes: a positive number of mm) and is then checked by the draft's own schema.
function parseSpec(fields: Record<string, string | undefined>): SpecOverrides | string {
  const raw = (k: string) => (fields[k] ?? "").trim();
  const spec: SpecOverrides = {};
  const bad: string[] = [];
  const pickFrom = (k: string, list: readonly number[]): number | null | undefined => {
    if (raw(k) === "") return undefined;
    const n = /^\d{1,4}$/.test(raw(k)) ? Number(raw(k)) : NaN;
    if (list.includes(n)) return n;
    bad.push(k);
    return null;
  };
  const layers = pickFrom("layers", SPEC_LAYERS);
  if (layers === 1 || layers === 2) spec.layers = layers;
  const track = pickFrom("minTrack", SPEC_TRACKS);
  if (typeof track === "number") {
    spec.minTrack = track;
    spec.minClearance = track;
  }
  const drill = pickFrom("minDrill", SPEC_DRILLS);
  if (typeof drill === "number") spec.minDrill = drill;
  for (const k of ["maxWidth", "maxHeight"] as const) {
    if (raw(k) === "") continue;
    const h = mmToHundredths(raw(k));
    if (h === null) bad.push(k);
    else spec[k] = h;
  }
  if (bad.length > 0) return `Not a valid board spec: check ${bad.join(", ")}.`;
  const check = Draft.shape.limits.safeParse({ maxWidth: 1, maxHeight: 1, ...spec });
  if (!check.success) return `Not a valid board spec: ${check.error.issues.map((i) => `${i.path.join(".")} ${i.message.toLowerCase()}`).join("; ")}.`;
  return spec;
}
