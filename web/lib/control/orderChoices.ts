// The order form's choices, from core's own lists: the same values the server validates (forms.ts). Built on the
// server and passed to the form as props, so the browser bundle does not carry the core library.
import { DEFAULT_ORDER, FINISHES, MASKS, optionLabel, SILKS, THICKNESSES } from "@fabswarm/core";
import type { OrderChoices } from "../../components/control/PostJobForm.tsx";
import { SPEC_DRILLS, SPEC_LAYERS, SPEC_TRACKS } from "./forms.ts";

const mm = (h: number) => (h / 100).toFixed(2);
const mil = (h: number) => Math.round(h / 2.54); // hundredths of a mm -> mil (0.10 mm = 4 mil)
const ofTrack = (h: number) => ({ value: String(h), label: `${mm(h)} mm${[10, 13, 15, 20].includes(h) ? ` (${mil(h)} mil)` : ""}` });

export const ORDER_CHOICES: OrderChoices = {
  quantities: [5, 10, 15, 20, 30, 50, 100],
  thicknesses: THICKNESSES,
  finishes: FINISHES.map((value) => ({ value, label: optionLabel("finish", value) })),
  masks: MASKS,
  silks: SILKS,
  defaults: DEFAULT_ORDER,
  spec: {
    layers: SPEC_LAYERS.map((n) => ({ value: String(n), label: `${n} ${n === 1 ? "layer" : "layers"}` })),
    tracks: SPEC_TRACKS.map(ofTrack),
    drills: SPEC_DRILLS.map((h) => ({ value: String(h), label: `${mm(h)} mm` })),
  },
};
