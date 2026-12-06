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

// What the client orders, as on a fab's order form (JLCPCB's quote page): how many boards and how they are finished.
// It is part of the draft, so it is fixed by the job's draftHash and every quote is priced for the same order.
// Thickness is in hundredths of a mm, copper in oz. "none" means bare copper: no surface finish, no solder mask
// (what an isolation mill makes).
// Every list here is append-only: a value once offered keeps its spelling, so old drafts and cards keep their hashes.
export const THICKNESSES = [40, 60, 80, 100, 120, 160, 200] as const;
export const FINISHES = ["none", "osp", "hasl", "hasl-lf", "enig", "immersion-silver", "immersion-tin", "hard-gold"] as const;
export const MASKS = ["none", "green", "red", "yellow", "blue", "white", "black", "purple", "matte-black", "matte-green"] as const;
// The optional fields of a fab's order form. Left out means "not specified": the manufacturer's standard, no check, no fee.
//   silk        silkscreen colour ("none": no legend printed)
//   tg          FR-4 glass transition temperature class, in deg C (130 is standard FR-4; 150 and 170 are high-TG)
//   via         how vias are finished (tented and plugged need a solder mask)
//   etest       electrical test of every board
//   outlineTol  board outline tolerance, in hundredths of a mm (20 = +-0.2 mm standard, 10 = +-0.1 mm precision)
//   mark        the fab's order number on the board: removed, or replaced by a barcode
export const SILKS = ["none", "white", "black", "yellow"] as const;
export const TGS = [130, 150, 170] as const;
export const VIAS = ["tented", "untented", "plugged", "epoxy-filled", "copper-filled"] as const;
export const ETESTS = ["flying-probe", "fixture"] as const;
export const OUTLINE_TOLS = [20, 10] as const;
export const MARKS = ["remove", "barcode"] as const;
export type Thickness = (typeof THICKNESSES)[number];
export type Finish = (typeof FINISHES)[number];
export type Mask = (typeof MASKS)[number];
export type Silk = (typeof SILKS)[number];
export type Tg = (typeof TGS)[number];
export type Via = (typeof VIAS)[number];
export type Etest = (typeof ETESTS)[number];
export type OutlineTol = (typeof OUTLINE_TOLS)[number];
export type Mark = (typeof MARKS)[number];

// The five required fields are unchanged; the optional ones have no default that could also be written out, so an order
// has exactly one byte form. A writer leaves a key out, never sets it to undefined (canonical JSON refuses undefined).
export const Order = z.strictObject({
  qty: pos.max(100_000),
  thickness: z.literal(THICKNESSES),
  copper: z.literal([1, 2]),
  finish: z.enum(FINISHES),
  mask: z.enum(MASKS),
  silk: z.enum(SILKS).optional(),
  tg: z.literal(TGS).optional(),
  via: z.enum(VIAS).optional(),
  etest: z.enum(ETESTS).optional(),
  outlineTol: z.literal(OUTLINE_TOLS).optional(),
  mark: z.enum(MARKS).optional(),
});
export type Order = z.infer<typeof Order>;

// A draft without an order asks for the smallest prototype run a mill or a fab will take: 5 bare boards, 1.6 mm, 1 oz.
export const DEFAULT_ORDER: Order = { qty: 5, thickness: 160, copper: 1, finish: "none", mask: "none" };

export const Draft = z
  .strictObject({
    v: z.literal(1),
    title: z.string().min(1).max(120),
    library: Hex32,
    parts: z.array(Part).min(1),
    nets: z.array(Net).min(1),
    // The board's size limits, plus an optional declared spec (hundredths of a mm). A declared value replaces the strictest
    // of the listed manufacturers' in the job's rules (mergeRules); left out, the job takes the strictest as before.
    limits: z.strictObject({
      maxWidth: pos,
      maxHeight: pos,
      layers: z.union([z.literal(1), z.literal(2)]).optional(),
      minTrack: pos.optional(),
      minClearance: pos.optional(),
      minDrill: pos.optional(),
    }),
    order: Order.optional(),
  })
  .superRefine((d, ctx) => {
    const via = d.order?.via;
    if ((via === "tented" || via === "plugged") && d.order?.mask === "none") {
      ctx.addIssue({ code: "custom", path: ["order", "via"], message: `${via} vias need a solder mask (mask is "none")` });
    }
    if (via !== undefined && d.limits.layers === 1) {
      ctx.addIssue({ code: "custom", path: ["order", "via"], message: "a single-sided board has no vias" });
    }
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

export const orderOf = (d: Pick<Draft, "order">): Order => d.order ?? DEFAULT_ORDER;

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

// v1 (HLD §9.4): base + area + holes + extra layers. Still accepted, so old cards and their quotes stay checkable.
export const RateCardV1 = z.strictObject({ v: z.literal(1), base: uint, perCm2: uint, perHole: uint, perExtraLayer: uint });
export type RateCardV1 = z.infer<typeof RateCardV1>;

// v2: priced the way a PCB fab such as JLCPCB prices an order (price.ts has the formula, checkOrder the validation).
//   offer     a flat special price for small runs of small boards (JLCPCB: 5 or 10 boards up to 102 × 102 mm),
//             kept only while every chosen option keeps it;
//   tiers     otherwise an engineering fee plus a price per m² of board area, by quantity (cheaper per m² for more);
//   options   the thicknesses, copper weights, finishes and mask colours the fab offers, each with its fee and whether
//             it keeps the special offer; anything not listed is not offered (the order is rejected). The groups silk,
//             tg, via, etest, outlineTol and mark are optional: a group or value missing from a card is not offered;
//   limits    board size and quantity the fab takes; anything outside is rejected;
//   smallDrill  a surcharge when the job allows holes below `below` (JLCPCB: under 0.3 mm);
//   perHole   drilling per hole per board (a mill drills every hole; a fab's price does not depend on it);
//   perExtraLayer  per order, for each copper layer beyond the first.
// Money in tinybars, lengths in hundredths of a mm, perM2 in tinybars per square metre of board.
const OptionFee = z.strictObject({ fee: uint, offer: z.boolean() });
// Numeric options are keyed by their decimal string in a card (JSON object keys are strings).
const numKeys = <T extends readonly number[]>(xs: T) => z.enum(xs.map(String) as [`${T[number]}`, ...`${T[number]}`[]]);
const Tier = z.strictObject({ minQty: pos, engineering: uint, perM2: uint });
export const RateCardV2 = z
  .strictObject({
    v: z.literal(2),
    offer: z
      .strictObject({
        maxWidth: pos,
        maxHeight: pos,
        prices: z.array(z.strictObject({ qty: pos, price: uint })).min(1).max(16),
      })
      .nullable(),
    tiers: z.array(Tier).min(1).max(16),
    options: z.strictObject({
      thickness: z.partialRecord(numKeys(THICKNESSES), OptionFee),
      copper: z.partialRecord(z.enum(["1", "2"]), OptionFee),
      finish: z.partialRecord(z.enum(FINISHES), OptionFee),
      mask: z.partialRecord(z.enum(MASKS), OptionFee),
      silk: z.partialRecord(z.enum(SILKS), OptionFee).optional(),
      tg: z.partialRecord(numKeys(TGS), OptionFee).optional(),
      via: z.partialRecord(z.enum(VIAS), OptionFee).optional(),
      etest: z.partialRecord(z.enum(ETESTS), OptionFee).optional(),
      outlineTol: z.partialRecord(numKeys(OUTLINE_TOLS), OptionFee).optional(),
      mark: z.partialRecord(z.enum(MARKS), OptionFee).optional(),
    }),
    limits: z.strictObject({ minWidth: pos, minHeight: pos, maxWidth: pos, maxHeight: pos, maxQty: pos }),
    smallDrill: z.strictObject({ below: pos, fee: uint }).nullable(),
    perHole: uint,
    perExtraLayer: uint,
  })
  .superRefine((c, ctx) => {
    if (c.tiers[0]!.minQty !== 1) ctx.addIssue({ code: "custom", path: ["tiers", 0, "minQty"], message: "the first tier must start at 1 board" });
    c.tiers.forEach((t, i) => {
      if (i > 0 && t.minQty <= c.tiers[i - 1]!.minQty) ctx.addIssue({ code: "custom", path: ["tiers", i, "minQty"], message: "tiers must rise in minQty" });
    });
    const qtys = c.offer?.prices.map((p) => p.qty) ?? [];
    if (new Set(qtys).size !== qtys.length) ctx.addIssue({ code: "custom", path: ["offer", "prices"], message: "one price per quantity" });
    if (c.limits.minWidth > c.limits.maxWidth || c.limits.minHeight > c.limits.maxHeight) ctx.addIssue({ code: "custom", path: ["limits"], message: "min size above max size" });
  });
export type RateCardV2 = z.infer<typeof RateCardV2>;

export const RateCard = z.union([RateCardV1, RateCardV2]);
export type RateCard = z.infer<typeof RateCard>;
