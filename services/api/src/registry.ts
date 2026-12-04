// The phase-1 stand-in for ENS: text records per (name, key) with a version history. `block` counts changes
// to one record (1, 2, …), the way the quote check uses the Sepolia block of a TextUpdated log in phase 3.
import type { Address, RegistryPort } from "@fabswarm/core";
import { tx, type Db } from "./db.ts";

export interface SeedRecord {
  name: string;
  key: string;
  value: string;
}

export class LocalRegistry implements RegistryPort {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async getText(name: string, key: string): Promise<string | null> {
    return this.latest(name, key)?.value ?? null;
  }

  async getAddress(name: string): Promise<Address | null> {
    return ((await this.getText(name, "addr")) as Address | null) ?? null;
  }

  async textHistory(name: string, key: string): Promise<{ block: number; value: string }[]> {
    return this.db
      .prepare("SELECT block, value FROM registry WHERE name = ? AND key = ? ORDER BY block")
      .all(name, key)
      .map((r) => ({ block: Number(r.block), value: String(r.value) }));
  }

  async currentBlock(name: string, key: string): Promise<number> {
    return this.latest(name, key)?.block ?? 0;
  }

  setText(name: string, key: string, value: string): number {
    return tx(this.db, () => {
      const block = (this.latest(name, key)?.block ?? 0) + 1;
      this.db.prepare("INSERT INTO registry (name, key, block, value) VALUES (?, ?, ?, ?)").run(name, key, block, value);
      return block;
    });
  }

  // Loads the records only into an empty registry. Returns whether it loaded anything.
  seed(records: SeedRecord[]): boolean {
    const n = Number(this.db.prepare("SELECT COUNT(*) AS n FROM registry").get()?.n ?? 0);
    if (n > 0) return false;
    for (const r of records) this.setText(r.name, r.key, r.value);
    return true;
  }

  private latest(name: string, key: string): { block: number; value: string } | null {
    const r = this.db.prepare("SELECT block, value FROM registry WHERE name = ? AND key = ? ORDER BY block DESC LIMIT 1").get(name, key);
    return r ? { block: Number(r.block), value: String(r.value) } : null;
  }
}
