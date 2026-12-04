// The order form's choices, from core's own lists: the same values the server validates (forms.ts). Built on the
// server and passed to the form as props, so the browser bundle does not carry the core library.
import { DEFAULT_ORDER, FINISHES, MASKS, optionLabel, THICKNESSES } from "@fabswarm/core";
import type { OrderChoices } from "../../components/control/PostJobForm.tsx";

export const ORDER_CHOICES: OrderChoices = {
  quantities: [5, 10, 15, 20, 30, 50, 100],
  thicknesses: THICKNESSES,
  finishes: FINISHES.map((value) => ({ value, label: optionLabel("finish", value) })),
  masks: MASKS,
  defaults: DEFAULT_ORDER,
};
