// The red badge. Wherever a name's agent-context starts with SIMULATED, this appears next to the name.
export function SimulatedBadge() {
  return (
    <span className="badge badge--simulated" title="This participant is simulated for the demo (its agent-context starts with SIMULATED)">
      SIMULATED
    </span>
  );
}

export function UnlistedBadge() {
  return (
    <span className="badge badge--unlisted" title="This address is not a name in the registry's lists">
      unlisted
    </span>
  );
}
