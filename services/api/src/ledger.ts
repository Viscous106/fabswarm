// The phase-1 stand-in for real money: integer tinybar balances, atomic transfers, and a Payment event per
// transfer so the money-flow page and the e2e test can account for every payment. Phase 2 replaces this with
// x402 on Hedera behind PaymentsPort / PaymentVerifierPort.
import { tx, type Db } from "./db.ts";
import { ApiError } from "./errors.ts";
import { appendEvent } from "./events.ts";

export class LedgerError extends ApiError {
  constructor(code: "INSUFFICIENT_FUNDS" | "BAD_AMOUNT" | "OVERFLOW") {
    super(code === "BAD_AMOUNT" ? 400 : 409, code);
  }
}

export interface LedgerTx {
  id: string;
  from: string;
  to: string;
  amount: number;
  reason: string;
  memo: Record<string, unknown> | null;
  ts: number;
}

export const FAUCET = "faucet";
export const escrowAccount = (jobId: number) => `escrow:job:${jobId}`;

// EVM addresses are one account whatever their checksum casing.
export const account = (a: string) => (/^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : a);

export class LocalLedger {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  balance(address: string): number {
    const r = this.db.prepare("SELECT balance FROM ledger_accounts WHERE address = ?").get(account(address));
    return r ? Number(r.balance) : 0;
  }

  balances(): { address: string; balance: number }[] {
    return this.db
      .prepare("SELECT address, balance FROM ledger_accounts ORDER BY address")
      .all()
      .map((r) => ({ address: String(r.address), balance: Number(r.balance) }));
  }

  faucet(address: string, amount: number): string {
    return this.move(FAUCET, address, amount, "faucet", null, false);
  }

  transfer(from: string, to: string, amount: number, reason: string, memo: Record<string, unknown> | null = null): string {
    return this.move(from, to, amount, reason, memo, true);
  }

  getTx(id: string): LedgerTx | null {
    const m = /^L-([1-9][0-9]*)$/.exec(id);
    if (!m) return null;
    const r = this.db.prepare("SELECT * FROM ledger_tx WHERE seq = ?").get(Number(m[1]));
    if (!r) return null;
    return {
      id,
      from: String(r.from_addr),
      to: String(r.to_addr),
      amount: Number(r.amount),
      reason: String(r.reason),
      memo: r.memo === null ? null : (JSON.parse(String(r.memo)) as Record<string, unknown>),
      ts: Number(r.ts),
    };
  }

  private move(fromRaw: string, toRaw: string, amount: number, reason: string, memo: Record<string, unknown> | null, debit: boolean): string {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new LedgerError("BAD_AMOUNT");
    const from = account(fromRaw);
    const to = account(toRaw);
    return tx(this.db, () => {
      if (amount > Number.MAX_SAFE_INTEGER - this.balance(to)) throw new LedgerError("OVERFLOW");
      if (debit) {
        if (this.balance(from) < amount) throw new LedgerError("INSUFFICIENT_FUNDS");
        this.db.prepare("UPDATE ledger_accounts SET balance = balance - ? WHERE address = ?").run(amount, from);
      }
      this.db
        .prepare("INSERT INTO ledger_accounts (address, balance) VALUES (?, ?) ON CONFLICT(address) DO UPDATE SET balance = balance + excluded.balance")
        .run(to, amount);
      const ts = Math.floor(Date.now() / 1000);
      const r = this.db
        .prepare("INSERT INTO ledger_tx (from_addr, to_addr, amount, reason, memo, ts) VALUES (?, ?, ?, ?, ?, ?)")
        .run(from, to, amount, reason, memo === null ? null : JSON.stringify(memo), ts);
      const id = `L-${Number(r.lastInsertRowid)}`;
      const jobId = typeof memo?.jobId === "number" ? memo.jobId : 0;
      appendEvent(this.db, "Payment", jobId, { txId: id, from, to, amount, reason, memo });
      return id;
    });
  }
}
