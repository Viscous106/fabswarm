// POST /registry/register: an agent registers itself (core/register.ts has the message). No operator token: the
// signature is the authority, exactly as on ENS, where the agent's own key owns its subname and resolver.
//
//   - the name must be one label under the market's root (<label>.<root>);
//   - the signer must be the registration's address;
//   - first come, first served: a name whose addr is another address is NAME_TAKEN; a name that already has records but
//     no addr (a seeded agent waiting for `pnpm seed`) is NAME_RESERVED, so nobody can grab mill or verifier first;
//   - a signature older or further ahead than REGISTRATION_MAX_AGE_S is STALE_SIGNATURE, and one not newer than the
//     name's last registration is REPLAYED (a captured registration cannot roll a rate card back);
//   - the role's list on the root (eth.fabswarm.manufacturers or .designers) gets the name, once. A name already in
//     the other list is ROLE_CONFLICT;
//   - every record is written in one transaction, each a new version in its history like any other registry write.
// A changed rate card is a new version with a new block, so quotes made on the old card are refused CARD_STALE, as usual.
import { REG_KEYS, Registration, REGISTRATION_MAX_AGE_S, registrationMessage, registrationRecords, ROLE_LIST_KEY } from "@fabswarm/core";
import { verifyMessage, type Hex } from "viem";
import { tx, type Db } from "./db.ts";
import { ApiError } from "./errors.ts";
import type { LocalRegistry } from "./registry.ts";

export interface RegisterResult {
  name: string;
  address: string;
  role: Registration["role"];
  created: boolean; // false: an update of the agent's own records
  records: { key: string; block: number }[]; // the records that changed, each with its new version
}

export async function registerAgent(o: { db: Db; registry: LocalRegistry; root: string; body: unknown; now: number }): Promise<RegisterResult> {
  const b = o.body as { registration?: unknown; signature?: unknown } | null;
  const parsed = Registration.safeParse(b?.registration);
  if (!parsed.success) throw new ApiError(400, "BAD_REGISTRATION", parsed.error.issues.map((i) => `${i.path.join(".") || "registration"}: ${i.message}`).join("; "));
  const r = parsed.data;
  if (typeof b?.signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(b.signature)) throw new ApiError(400, "BAD_SIGNATURE");

  const suffix = `.${o.root}`;
  const label = r.name.endsWith(suffix) ? r.name.slice(0, -suffix.length) : "";
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(label)) throw new ApiError(400, "BAD_NAME", `the name must be <label>${suffix}`);
  if (Math.abs(o.now - r.signedAt) > REGISTRATION_MAX_AGE_S) throw new ApiError(400, "STALE_SIGNATURE", `signedAt must be within ${REGISTRATION_MAX_AGE_S} s of the server's clock`);

  const ok = await verifyMessage({ address: r.address as Hex, message: registrationMessage(r), signature: b.signature as Hex }).catch(() => false);
  if (!ok) throw new ApiError(401, "BAD_SIGNATURE", "the signature is not the registration's address signing this registration");

  const owner = await o.registry.getText(r.name, REG_KEYS.addr);
  if (owner && owner.toLowerCase() !== r.address) throw new ApiError(409, "NAME_TAKEN", `${r.name} belongs to another key`);
  if (!owner && hasAnyRecord(o.db, r.name)) throw new ApiError(409, "NAME_RESERVED", `${r.name} is a seeded agent's name`);
  const last = Number((await o.registry.getText(r.name, REG_KEYS.signedAt)) ?? 0);
  if (r.signedAt <= last) throw new ApiError(409, "REPLAYED", "this registration is not newer than the name's last one");

  const lists = await Promise.all(
    (Object.entries(ROLE_LIST_KEY) as [Registration["role"], string][]).map(async ([role, key]) => ({ role, key, names: parseList(await o.registry.getText(o.root, key)) })),
  );
  if (lists.some((l) => l.role !== r.role && l.names.includes(r.name))) throw new ApiError(409, "ROLE_CONFLICT", `${r.name} is already listed with another role`);

  const records: { key: string; block: number }[] = [];
  const current = new Map<string, string | null>();
  for (const { key } of registrationRecords(r)) current.set(key, await o.registry.getText(r.name, key));
  tx(o.db, () => {
    // The checks above awaited; repeat the ownership check inside the (synchronous) transaction, so two registrations of one
    // name racing each other cannot both win.
    const nowOwner = latest(o.db, r.name, REG_KEYS.addr);
    if ((nowOwner ?? null) !== (owner ?? null)) throw new ApiError(409, "NAME_TAKEN", `${r.name} was registered meanwhile`);
    for (const { key, value } of registrationRecords(r)) {
      if (current.get(key) === value) continue; // unchanged: no new version, so an unchanged card keeps its block
      records.push({ key, block: o.registry.setText(r.name, key, value) });
    }
    const mine = lists.find((l) => l.role === r.role)!;
    if (!mine.names.includes(r.name)) records.push({ key: `${o.root} ${mine.key}`, block: o.registry.setText(o.root, mine.key, JSON.stringify([...mine.names, r.name])) });
  });
  return { name: r.name, address: r.address, role: r.role, created: !owner, records };
}

function latest(db: Db, name: string, key: string): string | undefined {
  const row = db.prepare("SELECT value FROM registry WHERE name = ? AND key = ? ORDER BY block DESC LIMIT 1").get(name, key);
  return row ? String(row.value) : undefined;
}

function hasAnyRecord(db: Db, name: string): boolean {
  return db.prepare("SELECT 1 AS x FROM registry WHERE name = ? LIMIT 1").get(name) !== undefined;
}

function parseList(v: string | null): string[] {
  if (!v) return [];
  try {
    const a: unknown = JSON.parse(v);
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
