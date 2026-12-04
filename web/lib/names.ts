// Names for addresses. The ledger and the job board speak in addresses; people need names. The registry is the
// only source: the lists eth.fabswarm.manufacturers and eth.fabswarm.designers, plus verifier.<root>, each resolved
// forward (name -> address) and matched back. An address nobody listed stays raw and is shown as "unlisted"
// (HLD section 8).
import { RECORD, verifierName } from "./keys.ts";

export type Role = "manufacturer" | "designer" | "verifier";

export interface NameRecord {
  name: string;
  role: Role;
  address: string | null;
  agentContext: string | null;
}

export interface NameBook {
  readonly records: readonly NameRecord[];
  readonly byName: ReadonlyMap<string, NameRecord>;
  readonly byAddress: ReadonlyMap<string, NameRecord>;
  // Chain mode: the JobBoard contract's address, which holds every bounty. Shown as the escrow it is, not as an unlisted stranger.
  readonly escrowAddresses?: ReadonlySet<string>;
}

export interface NameBookOptions {
  escrowAddresses?: readonly string[];
}

const EVM = /^0x[0-9a-fA-F]{40}$/;
// EVM addresses are one account whatever their checksum casing (the ledger does the same).
export const normalizeAccount = (a: string): string => (EVM.test(a) ? a.toLowerCase() : a);

export function buildNameBook(records: readonly NameRecord[], opts: NameBookOptions = {}): NameBook {
  const byName = new Map<string, NameRecord>();
  const byAddress = new Map<string, NameRecord>();
  for (const r of records) {
    byName.set(r.name, r);
    if (r.address) byAddress.set(normalizeAccount(r.address), r);
  }
  const escrowAddresses = new Set((opts.escrowAddresses ?? []).map(normalizeAccount));
  return { records, byName, byAddress, ...(escrowAddresses.size > 0 ? { escrowAddresses } : {}) };
}

export const lookupName = (book: NameBook, name: string): NameRecord | null => book.byName.get(name) ?? null;
export const lookupAddress = (book: NameBook, address: string): NameRecord | null => book.byAddress.get(normalizeAccount(address)) ?? null;

// "SIMULATED" at the start of a name's agent-context marks it as a demo participant. Always shown as a red badge.
export function isSimulated(agentContext: string | null | undefined): boolean {
  return typeof agentContext === "string" && agentContext.trimStart().startsWith("SIMULATED");
}

// Everything a page needs to show who a party is.
export interface Party {
  kind: "name" | "address" | "escrow" | "faucet";
  address: string | null; // the raw account string, when there is one
  name: string | null;
  label: string; // what to print
  role: Role | null;
  listed: boolean; // false means: show an "unlisted" tag
  simulated: boolean;
}

export function describeAddress(book: NameBook, account: string): Party {
  const rec = lookupAddress(book, account);
  if (rec) return fromRecord(rec, account);
  if (book.escrowAddresses?.has(normalizeAccount(account))) {
    const a = normalizeAccount(account);
    return { kind: "escrow", address: account, name: null, label: `escrow (contract ${a.slice(0, 8)}…${a.slice(-4)})`, role: null, listed: true, simulated: false };
  }
  const escrow = /^escrow:job:(\d+)$/.exec(account);
  if (escrow) return { kind: "escrow", address: account, name: null, label: `escrow, job ${escrow[1]}`, role: null, listed: true, simulated: false };
  if (account === "faucet") return { kind: "faucet", address: account, name: null, label: "faucet", role: null, listed: true, simulated: false };
  return { kind: "address", address: account, name: null, label: account, role: null, listed: false, simulated: false };
}

// A quote log names its manufacturer; the name may or may not be one the registry lists.
export function describeName(book: NameBook, name: string): Party {
  const rec = lookupName(book, name);
  if (rec) return fromRecord(rec, rec.address);
  return { kind: "name", address: null, name, label: name, role: null, listed: false, simulated: false };
}

function fromRecord(rec: NameRecord, address: string | null): Party {
  return { kind: "name", address, name: rec.name, label: rec.name, role: rec.role, listed: true, simulated: isSimulated(rec.agentContext) };
}

// A list record is a JSON array of names. Anything else reads as an empty list.
export function parseNameList(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (Array.isArray(v) && v.every((x) => typeof x === "string")) return [...new Set(v as string[])];
  } catch {
    // not JSON: an empty list
  }
  return [];
}

// The part of the registry this file needs; core's RegistryPort satisfies it.
export interface RegistryReader {
  getText(name: string, key: string): Promise<string | null>;
  getAddress(name: string): Promise<string | null>;
}

export async function loadNameBook(reg: RegistryReader, rootName: string, opts: NameBookOptions = {}): Promise<NameBook> {
  const [manufacturers, designers] = await Promise.all([
    reg.getText(rootName, RECORD.manufacturers),
    reg.getText(rootName, RECORD.designers),
  ]);
  const wanted = new Map<string, Role>();
  for (const n of parseNameList(manufacturers)) wanted.set(n, "manufacturer");
  for (const n of parseNameList(designers)) if (!wanted.has(n)) wanted.set(n, "designer");
  const verifier = verifierName(rootName);
  if (!wanted.has(verifier)) wanted.set(verifier, "verifier");
  const records = await Promise.all(
    [...wanted].map(async ([name, role]): Promise<NameRecord> => {
      const [address, agentContext] = await Promise.all([reg.getAddress(name), reg.getText(name, RECORD.agentContext)]);
      return { name, role, address, agentContext };
    }),
  );
  return buildNameBook(records, opts);
}
