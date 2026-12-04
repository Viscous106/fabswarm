// Small text formatters. Times are UTC and spelled out, so the server render and the browser agree (no
// hydration mismatch, no "3 minutes ago" that is stale the moment it is printed).

export function shortHash(value: string, head = 10, tail = 6): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function formatUtc(unixSeconds: number, withDate = false): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return "–";
  const iso = new Date(unixSeconds * 1000).toISOString(); // 2026-12-01T14:00:00.000Z
  return withDate ? `${iso.slice(0, 10)} ${iso.slice(11, 19)}` : iso.slice(11, 19);
}

// The HLD stores lengths in hundredths of a millimetre.
export function formatLength(hundredthsMm: number): string {
  return `${(hundredthsMm / 100).toFixed(2)} mm`;
}

// "12-01 14:00:00": month, day and time in UTC, for tables.
export function formatUtcShort(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return "\u2013";
  return new Date(unixSeconds * 1000).toISOString().slice(5, 19).replace("T", " ");
}
