import Link from "next/link";
import { shortHash } from "../lib/format.ts";
import type { Party } from "../lib/names.ts";
import { SimulatedBadge, UnlistedBadge } from "./Badge.tsx";

// Who a party is: its registry name (linked to its page), or the raw address marked unlisted, or one of the
// ledger's own accounts. A SIMULATED name always carries the red badge.
export function PartyName({ party, short = true }: { party: Party; short?: boolean }) {
  return (
    <span className="party">
      {party.name !== null ? (
        <Link className="party__name" href={`/m/${encodeURIComponent(party.name)}`}>
          {party.label}
        </Link>
      ) : party.kind === "address" ? (
        <span className="party__raw" title={party.address ?? undefined}>
          {short ? shortHash(party.label, 8, 6) : party.label}
        </span>
      ) : (
        <span className="party__name">{party.label}</span>
      )}
      {party.simulated ? <SimulatedBadge /> : null}
      {!party.listed ? <UnlistedBadge /> : null}
    </span>
  );
}
