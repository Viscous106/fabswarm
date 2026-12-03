// Data shapes from HLD §9. Every object here is hashed as canonical JSON, so the schemas are strict
// (no unknown keys) and every number is a non-negative integer in fixed units:
// tinybars for money, hundredths of a mm for lengths, whole mm² for area.
import { z } from "zod";
import type { Hex } from "./canonical.ts";

// Must match the keys of pipeline/library/manifest.json (task H1).
export const LIBRARY_FOOTPRINTS = [
  "R_1206",
  "C_1206",
  "LED_1206",
  "PinHeader_1x02_P2.54",
  "PinHeader_1x03_P2.54",
  "PinHeader_1x04_P2.54",
  "PinHeader_1x05_P2.54",
  "PinHeader_1x06_P2.54",
  "PinHeader_1x07_P2.54",
  "PinHeader_1x08_P2.54",
  "TO92",
  "Terminal_1x02_P5.00",
  "DIP8",
] as const;
export type Footprint = (typeof LIBRARY_FOOTPRINTS)[number];

// Pad count per footprint, so a draft can't name a pin the part doesn't have.
export const LIBRARY_PADS: Record<Footprint, number> = {
  R_1206: 2,
  C_1206: 2,
  LED_1206: 2,
  "PinHeader_1x02_P2.54": 2,
  "PinHeader_1x03_P2.54": 3,
  "PinHeader_1x04_P2.54": 4,
  "PinHeader_1x05_P2.54": 5,
  "PinHeader_1x06_P2.54": 6,
  "PinHeader_1x07_P2.54": 7,
  "PinHeader_1x08_P2.54": 8,
  TO92: 3,
  "Terminal_1x02_P5.00": 2,
  DIP8: 8,
};

const uint = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const pos = uint.min(1);
// Lowercase only, so a hash or address has exactly one byte form inside hashed objects.
// Plain regex strings (not z.custom) so the schemas convert to JSON Schema for MCP tool inputs.
export const Hex32 = z.string().regex(/^0x[0-9a-f]{64}$/, "expected a lowercase 32-byte 0x hex string") as unknown as z.ZodType<Hex>;
export const EvmAddress = z
  .string()
  .regex(/^0x[0-9a-f]{40}$/, "expected a lowercase 20-byte 0x address") as unknown as z.ZodType<`0x${string}`>;

const Part = z.strictObject({ ref: z.string().regex(/^[A-Z]+[1-9][0-9]*$/), fp: z.enum(LIBRARY_FOOTPRINTS) });
const Net = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9_+\-/.]{1,64}$/, "net names: letters, digits and _ + - / . only"),
  pins: z.array(z.string().regex(/^[A-Z]+[1-9][0-9]*\.[1-9][0-9]*$/)).min(2),
});

export const Draft = z
  .strictObject({
    v: z.literal(1),
    title: z.string().min(1).max(120),
    library: Hex32,
    parts: z.array(Part).min(1),
    nets: z.array(Net).min(1),
    limits: z.strictObject({ maxWidth: pos, maxHeight: pos }),
  })
  .superRefine((d, ctx) => {
    const fpOf = new Map<string, Footprint>();
    d.parts.forEach((p, i) => {
      if (fpOf.has(p.ref)) ctx.addIssue({ code: "custom", path: ["parts", i, "ref"], message: `duplicate ref ${p.ref}` });
      fpOf.set(p.ref, p.fp);
    });
    const netNames = new Set<string>();
    const used = new Map<string, string>();
    d.nets.forEach((n, i) => {
      if (netNames.has(n.name)) ctx.addIssue({ code: "custom", path: ["nets", i, "name"], message: `duplicate net ${n.name}` });
      netNames.add(n.name);
      n.pins.forEach((pin, j) => {
        const path = ["nets", i, "pins", j];
        const [ref = "", num = "0"] = pin.split(".");
        const fp = fpOf.get(ref);
        if (fp === undefined) ctx.addIssue({ code: "custom", path, message: `pin ${pin}: no part ${ref}` });
        else if (Number(num) > LIBRARY_PADS[fp]) ctx.addIssue({ code: "custom", path, message: `pin ${pin}: ${fp} has ${LIBRARY_PADS[fp]} pads` });
        const other = used.get(pin);
        if (other !== undefined) ctx.addIssue({ code: "custom", path, message: `pin ${pin} is in nets ${other} and ${n.name}` });
        used.set(pin, n.name);
      });
    });
  });
export type Draft = z.infer<typeof Draft>;

export const Rules = z.strictObject({
  v: z.literal(1),
  layers: z.union([z.literal(1), z.literal(2)]),
  minTrack: pos,
  minClearance: pos,
  minDrill: pos,
  edgeClearance: uint,
  maxWidth: pos,
  maxHeight: pos,
});
export type Rules = z.infer<typeof Rules>;

export const Features = z.strictObject({ areaMm2: uint, width: uint, height: uint, holes: uint, layers: uint });
export type Features = z.infer<typeof Features>;

export const Report = z.strictObject({
  v: z.literal(1),
  jobId: uint,
  designer: EvmAddress,
  layoutHash: Hex32,
  draftHash: Hex32,
  rulesHash: Hex32,
  image: z.string().min(1),
  checks: z.strictObject({
    parts: z.boolean(),
    geometry: z.boolean(),
    nets: z.boolean(),
    drcErrors: uint,
    unconnected: uint,
    outline: z.boolean(),
    layers: z.boolean(),
  }),
  features: Features,
  pass: z.boolean(),
});
export type Report = z.infer<typeof Report>;

export const RateCard = z.strictObject({ v: z.literal(1), base: uint, perCm2: uint, perHole: uint, perExtraLayer: uint });
export type RateCard = z.infer<typeof RateCard>;
