import { formatHbar, formatTinybars, type Tinybars } from "../lib/money.ts";

// The unit amounts are shown in. HBAR by default; a Tachi deployment sets NEXT_PUBLIC_PCBX_AMOUNT_UNIT=tFAB (its test token
// has 8 decimals, the same scale as tinybars, so the formatting is unchanged and only the label differs).
export const AMOUNT_UNIT = process.env.NEXT_PUBLIC_PCBX_AMOUNT_UNIT?.trim() || "HBAR";
const BASE_UNIT = AMOUNT_UNIT === "HBAR" ? "tinybars" : `${AMOUNT_UNIT} base units`;

// An amount in HBAR (or the configured unit). The exact integer is in the tooltip: that is the number a stranger recomputes.
export function Hbar({ tinybars, unit = true, strike = false }: { tinybars: Tinybars; unit?: boolean; strike?: boolean }) {
  return (
    <span className={strike ? "hbar hbar--strike" : "hbar"} title={`${formatTinybars(tinybars)} ${BASE_UNIT}`}>
      {formatHbar(tinybars)}
      {unit ? <span className="hbar__unit"> {AMOUNT_UNIT}</span> : null}
    </span>
  );
}
