# Pricing and validation, the way a PCB fab does it

Manufacturers price and validate an order the way JLCPCB does. The client agent, the manufacturer and the website all
run the same functions in `packages/core` (`checkOrder`, `price`, `priceLines`). Anyone can recompute a verdict or a
price from public, hash-checked inputs:

- the manufacturer's rules and rate card (registry records `eth.fabswarm.pcb.rules` and `eth.fabswarm.pcb.ratecard`);
- the job's rules file (`rulesHash`);
- the draft's order (`draftHash`);
- the verifier's measured board (`reportHash`).

## 1. The order (part of the draft)

`order` works like the order form on a fab's quote page. It sits inside the draft, so the job's `draftHash` fixes it
and every quote prices the same order.

| Field | Values | Default |
|---|---|---|
| `qty` | 1 to 100,000 boards | 5 |
| `thickness` | 0.4, 0.6, 0.8, 1.0, 1.2, 1.6 or 2.0 mm (in hundredths) | 1.6 mm |
| `copper` | 1 or 2 oz | 1 |
| `finish` | `none` (bare copper), `osp`, `hasl`, `hasl-lf`, `enig` | `none` |
| `mask` | `none`, `green`, `red`, `yellow`, `blue`, `white`, `black`, `purple` | `none` |

A draft with no order asks for the default: 5 bare boards, which both demo manufacturers make.

## 2. Validation: `checkOrder` (reject or surcharge, as a fab does)

JLCPCB cancels files that go beyond its capabilities. Anything within them is either an option you choose or a
surcharge added at file review. `checkOrder` sorts every issue the same way.

| Severity | Code | When |
|---|---|---|
| reject | `CAPABILITY` | The job's rules allow finer features than the machine makes: track, clearance, drill, edge clearance, layers or board size. Each one is named. |
| reject | `LAYERS` | The board uses more copper layers than the machine makes. |
| reject | `SIZE_MIN`, `SIZE_MAX` | The board is outside the card's limits. Either orientation is accepted. |
| reject | `QTY_MAX` | More boards than the manufacturer takes in one order. |
| reject | `OPTION` | A thickness, copper weight, finish or mask that is not on the card. |
| extra | `OPTION_FEE` | An option with a price. |
| extra | `SMALL_DRILL` | The job allows holes below the card's standard (JLCPCB: under 0.3 mm). |
| extra | `NO_OFFER` | The special price does not apply. The reason is given. |

What happens on a reject:

- The manufacturer refuses to quote: `409 CANNOT_MAKE`, and the reasons go in `message` for a human reader.
- If a quote arrives anyway, the client agent refuses it with reason `RULES`.
- The receipt on the job page shows the check.

Small holes are charged on the job's **declared** minimum drill, as on JLCPCB's order form, not on whatever the file
contains.

## 3. Price: `price` (rate card v2)

```
if the board fits the offer (either way round), qty is one the offer lists, and every chosen option keeps the offer:
    base = the offer's price for that qty
else:
    tier = the last tier with minQty <= qty
    base = tier.engineering + ceil(areaMm2 x qty x tier.perM2 / 1,000,000)
price = base + fee(thickness) + fee(copper) + fee(finish) + fee(mask)
      + (smallDrill.fee if the job's minDrill < smallDrill.below)
      + holes x qty x perHole + (layers - 1) x perExtraLayer
```

All values are integers: tinybars, hundredths of a mm and mm2. The products are exact (BigInt), and a total too large
to represent safely throws. `priceLines` gives the same result line by line, with the arithmetic written out, for
receipts.

v1 cards (HLD section 9.4, `base + area + holes + extra layers`) are still accepted, so old cards and their quotes stay
checkable.

## 4. The demo cards

Demo exchange rate: **1 USD = 0.1 HBAR = 10,000,000 tinybars**. Both cards are in `packages/core/src/cards.ts`. The
registry seed publishes exactly these, and a test checks that.

### `sim.fabswarm.eth`: a fab priced like JLCPCB (SIMULATED: it quotes x1.4 of its own card)

Sources:

- capabilities: <https://jlcpcb.com/capabilities/pcb-capabilities>;
- extra-charge rules: <https://jlcpcb.com/help/article/in-what-cases-will-there-be-charged-extra>;
- prices observed on <https://cart.jlcpcb.com/quote> on 2 Dec 2026 (2-layer FR-4, web price, not logged in, shipping
  excluded). Observed, not official: JLCPCB publishes no price formula.

| Card value | From |
|---|---|
| Offer: $4 for 5, $5 for 10, boards up to 102 x 102 mm | The quote page's 5 and 10 pcs prices. The help page states the 102 x 102 mm limit. |
| Tier 1+: $4 engineering + $96.50 per m2 | Fits the observed prices: 20 pcs $23.30, 150 x 150 x 5 $14.90 (card: $14.86), 200 x 200 x 5 $23.30. |
| Tier 50+: $10.80 + $74.60 per m2 | Reproduces the observed 50 / 100 / 200 / 500 pcs prices exactly: $48.10, $85.40, $160.00, $383.80. |
| ENIG +$17.70, lead-free HASL +$1.30, 2 oz copper +$36.40 | Observed surcharges on 5 pcs at 100 x 100 mm. |
| 2.0 mm and 0.4 mm lose the offer, +$29 | Observed: those thicknesses switch to a $33 engineering fee. |
| Holes below 0.3 mm: +$17.37 | Observed via surcharge. The capabilities page says holes under 0.3 mm cost extra. |
| Limits 3 x 3 mm to 670 x 600 mm | Capabilities page, 2 layers. |
| Rules: 0.10 mm track and space, 0.15 mm drill, 0.20 mm to edge | Capabilities page, 1 to 2 layers. |

**Simplification:** this card also offers bare copper (`none` finish and mask), which JLCPCB does not. Without it, the
demo's default order could not be quoted by both manufacturers.

`price.test.ts` checks the card against each observed price.

### `mill.fabswarm.eth`: our desktop mill (an Ender 3 with a spindle)

- No offer.
- 0.6 HBAR engineering (setup: clamping, touch-off, bit changes).
- 76 HBAR per m2 (milling time).
- 0.001 HBAR per hole per board (drilling).
- Bare 1.6 mm, 1 oz, single-sided boards only.
- At most 10 per order.
- Boards from 5 x 5 mm to 100 x 75 mm (either way round). The outline is milled out of larger clamped stock, so a small board
  is fine; a 10 mm minimum used to refuse the smallest boards, which are exactly the ones that win.

The rules are still the HLD's A1 placeholders until the machine is measured.

### The demo board

The board is 812 mm2 with 14 holes, ordered with the default order of 5 bare boards.

| Manufacturer | Its card says | It quotes | Verdict |
|---|---|---|---|
| sim (JLC-style) | 0.4 HBAR, the $4 offer | 0.56 HBAR (x1.4), **the cheapest quote** | refused, `AMOUNT` |
| mill | 0.6 + 0.30856 + 0.07 = 0.97856 HBAR | 0.97856 HBAR | paid |
