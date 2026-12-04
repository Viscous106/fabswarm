import type { JobState } from "@fabswarm/core";

export function StateChip({ state }: { state: JobState }) {
  return <span className={`state state--${state}`}>{state}</span>;
}
