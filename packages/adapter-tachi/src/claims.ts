// A PaymentClaims store that survives restarts, for Tachi sellers (one file per seller, one process).
//
// What must be durable on Tachi is less than on Hedera, because the chain itself remembers each payment: AgentWallet
// refuses a nonce twice (NONCE_USED) and the seller finds an earlier settlement from the wallet's Paid log
// (requireTachiPayment's settledBefore). So:
//   - in-flight locks ("pending") live in memory only. After a crash a retried payment is simply claimed again; if it had
//     been settled, the gate sees the Paid log and does not settle twice;
//   - completed responses are written to disk (atomically: temp file, then rename) BEFORE complete() returns, so a buyer
//     that retries after a restart gets the response it paid for replayed, not a second run.
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { PaymentClaims, StoredResponse } from "@fabswarm/core/server";

export async function openTachiFileClaims(path: string): Promise<PaymentClaims & { size(): number }> {
  const done = new Map<string, StoredResponse>();
  if (existsSync(path)) {
    const saved = JSON.parse(readFileSync(path, "utf8")) as Record<string, StoredResponse>;
    for (const [k, v] of Object.entries(saved)) done.set(k, v);
  }
  const pending = new Set<string>();
  let writing: Promise<void> = Promise.resolve();
  const persist = () => {
    const text = `${JSON.stringify(Object.fromEntries(done), null, 1)}\n`;
    writing = writing.then(async () => {
      await mkdir(dirname(path), { recursive: true });
      const tmp = `${path}.tmp-${process.pid}`;
      await writeFile(tmp, text);
      await rename(tmp, path);
    });
    return writing;
  };

  return {
    async claim(ref) {
      const r = done.get(ref);
      if (r) return r;
      if (pending.has(ref)) return "pending";
      pending.add(ref);
      return "fresh";
    },
    async release(ref) {
      pending.delete(ref);
    },
    async complete(ref, response) {
      done.set(ref, response);
      try {
        await persist();
      } finally {
        pending.delete(ref);
      }
    },
    size: () => done.size,
  };
}
