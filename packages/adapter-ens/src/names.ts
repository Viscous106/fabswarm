// The app calls its names *.fabswarm.eth and its keys eth.fabswarm.*. If the records live under another ENS root (a test
// root, or a different registered name), e.g. other.eth with keys eth.other.*, an alias maps one onto the other at the
// adapter boundary, so nothing else changes. With the same root on both sides there is no alias.

export interface Alias {
  fromRoot: string; // e.g. "fabswarm.eth"
  toRoot: string; // e.g. "fabswarm.eth"
  fromKeyPrefix?: string; // e.g. "eth.fabswarm."
  toKeyPrefix?: string; // e.g. "eth.fabswarm."
}

export function mapName(name: string, a: Alias | undefined): string {
  if (!a) return name;
  const n = name.toLowerCase();
  if (n === a.fromRoot) return a.toRoot;
  if (n.endsWith(`.${a.fromRoot}`)) return `${n.slice(0, -a.fromRoot.length)}${a.toRoot}`;
  return name;
}

export function mapKey(key: string, a: Alias | undefined): string {
  if (!a?.fromKeyPrefix || a.toKeyPrefix === undefined) return key;
  return key.startsWith(a.fromKeyPrefix) ? a.toKeyPrefix + key.slice(a.fromKeyPrefix.length) : key;
}

// The other direction, for writing: a JSON list of the app's names -> the same list in ENS names.
export function mapNameList(value: string, a: Alias | undefined): string {
  if (!a) return value;
  let v: unknown;
  try {
    v = JSON.parse(value);
  } catch {
    return value;
  }
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return value;
  return JSON.stringify(v.map((n: string) => mapName(n, a)));
}

// Values that list names (eth.fabswarm.manufacturers, eth.fabswarm.designers) are JSON arrays of names; mapping them back keeps
// the app's lookups on its own names. Anything that is not such an array is returned unchanged.
export function unmapNameList(value: string, a: Alias | undefined): string {
  if (!a) return value;
  let v: unknown;
  try {
    v = JSON.parse(value);
  } catch {
    return value;
  }
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return value;
  const back = (n: string) => {
    const l = n.toLowerCase();
    if (l === a.toRoot) return a.fromRoot;
    if (l.endsWith(`.${a.toRoot}`)) return `${l.slice(0, -a.toRoot.length)}${a.fromRoot}`;
    return n;
  };
  return JSON.stringify(v.map(back));
}
