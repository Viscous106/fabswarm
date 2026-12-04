// Content-addressed file store: drafts, rules, layouts, reports and fab files, each stored under the keccak256
// of its exact bytes. Hashes on the job board point here, so anyone can fetch a file and re-hash it.
// JSON objects must be uploaded as canonical bytes (canonicalBytes) for their hash to equal hashJson(obj).
import { hashBytes, type Hex } from "@fabswarm/core";
import type { Db } from "./db.ts";

export const MAX_FILE_BYTES = 2_000_000;

export function putFile(db: Db, bytes: Uint8Array, mime = "application/octet-stream"): Hex {
  const hash = hashBytes(bytes);
  db.prepare("INSERT OR IGNORE INTO files (hash, bytes, mime) VALUES (?, ?, ?)").run(hash, bytes, mime);
  return hash;
}

export function getFile(db: Db, hash: string): { bytes: Uint8Array; mime: string } | null {
  const r = db.prepare("SELECT bytes, mime FROM files WHERE hash = ?").get(hash);
  return r ? { bytes: r.bytes as Uint8Array, mime: String(r.mime) } : null;
}
