// One SQLite file holds the whole phase-1 market: files, ledger, registry, job board and the event log.
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path, { timeout: 5000 }); // wait for another writer (e.g. a seed script) instead of failing
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS files (hash TEXT PRIMARY KEY, bytes BLOB NOT NULL, mime TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, job_id INTEGER NOT NULL, data TEXT NOT NULL, ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ledger_accounts (address TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK (balance >= 0));
    CREATE TABLE IF NOT EXISTS ledger_tx (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, from_addr TEXT NOT NULL, to_addr TEXT NOT NULL, amount INTEGER NOT NULL,
      reason TEXT NOT NULL, memo TEXT, ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS registry (
      name TEXT NOT NULL, key TEXT NOT NULL, block INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY (name, key, block));
    CREATE TABLE IF NOT EXISTS jobs (
      job_id INTEGER PRIMARY KEY AUTOINCREMENT, client TEXT NOT NULL, bounty INTEGER NOT NULL,
      draft_hash TEXT NOT NULL, rules_hash TEXT NOT NULL,
      commit_dl INTEGER NOT NULL, reveal_dl INTEGER NOT NULL, score_dl INTEGER NOT NULL,
      settled TEXT, winner TEXT, best_designer TEXT, best_area INTEGER, best_order INTEGER);
    CREATE TABLE IF NOT EXISTS commits (job_id INTEGER NOT NULL, designer TEXT NOT NULL, commitment TEXT NOT NULL, PRIMARY KEY (job_id, designer));
    CREATE TABLE IF NOT EXISTS reveals (
      job_id INTEGER NOT NULL, designer TEXT NOT NULL, layout_hash TEXT NOT NULL, ord INTEGER NOT NULL, PRIMARY KEY (job_id, designer));
    CREATE TABLE IF NOT EXISTS scores (
      job_id INTEGER NOT NULL, designer TEXT NOT NULL, pass INTEGER NOT NULL, area_mm2 INTEGER NOT NULL, report_hash TEXT NOT NULL,
      PRIMARY KEY (job_id, designer));
    CREATE TABLE IF NOT EXISTS prints (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, type TEXT NOT NULL, manufacturer TEXT NOT NULL, ref TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS quote_logs (signature TEXT PRIMARY KEY, seq INTEGER NOT NULL);
  `);
  return db;
}

let savepoints = 0;

// Run fn inside one write transaction; roll back if it throws. Nested calls use savepoints, so a job post
// (which moves the bounty through the ledger, itself transactional) commits or rolls back as one unit.
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) {
    const sp = `sp${++savepoints}`;
    db.exec(`SAVEPOINT ${sp}`);
    try {
      const out = fn();
      db.exec(`RELEASE ${sp}`);
      return out;
    } catch (e) {
      quietly(() => db.exec(`ROLLBACK TO ${sp}`));
      quietly(() => db.exec(`RELEASE ${sp}`));
      throw e;
    }
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    quietly(() => db.exec("ROLLBACK")); // the failing statement may already have ended the transaction
    throw e;
  }
}

function quietly(f: () => void): void {
  try {
    f();
  } catch {
    // keep the original error
  }
}
