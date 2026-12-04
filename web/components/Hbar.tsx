import { formatHbar, formatTinybars, type Tinybars } from "../lib/money.ts";

// An amount in HBAR. The exact tinybars are in the tooltip: that integer is the number a stranger recomputes.
export function Hbar({ tinybars, unit = true, strike = false }: { tinybars: Tinybars; unit?: boolean; strike?: boolean }) {
  return (
    <span className={strike ? "hbar hbar--strike" : "hbar"} title={`${formatTinybars(tinybars)} tinybars`}>
      {formatHbar(tinybars)}
      {unit ? <span className="hbar__unit"> HBAR</span> : null}
    </span>
  );
}
