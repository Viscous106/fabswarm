// When the chain indexer may start. Payee labelling is a snapshot at index time (indexer.ts): a memo payment read BEFORE its
// recipient is in the registry is counted in ignoredMemoTransfers and never shown. On a fresh database against a chain that
// already has payments, `pnpm seed` (which writes the payees' `eth.fabswarm.hedera-account` over HTTP) can only run once the API
// listens, so main.ts listens first and starts the indexer here: as soon as the verifier's record is in the registry, or after
// a bounded wait with ONE warning. While it waits, /health answers 503 with the reason (ChainMode.setWaiting) and the same
// indexedBlock as at start, so a script waiting for the 200 keeps waiting; the first seed ends the wait within a second.
// A persistent database that was seeded earlier starts immediately.
import type { RegistryPort } from "@fabswarm/core";
import type { ChainMode } from "./mode.ts";
import { DEFAULT_PAYEE_NAMES, verifierRegistered, type PayeeNames } from "./payees.ts";

export const WAITING_FOR_PAYEES = "waiting for payee records (seed the registry)";
export const DEFAULT_INDEX_WAIT_SECONDS = 120;

export type StartOutcome = "ready" | "seeded" | "timeout" | "cancelled";

export interface StartOptions {
  mode: Pick<ChainMode, "indexer" | "setWaiting">;
  registry: Pick<RegistryPort, "getText">;
  names?: PayeeNames;
  waitMs: number; // how long to hold the indexer back (0: not at all)
  checkMs?: number; // between looks at the registry (default 1000)
  indexerPollMs?: number; // the indexer's own poll interval once started
  log: (line: string) => void;
  now?: () => number;
}

// Starts the indexer (not awaited by the caller: main.ts is already listening). `started` resolves when it has been started.
export function startIndexerWhenReady(o: StartOptions): { started: Promise<StartOutcome>; cancel(): void } {
  const names = o.names ?? DEFAULT_PAYEE_NAMES;
  const now = o.now ?? Date.now;
  const checkMs = o.checkMs ?? 1000;
  let cancelled = false;
  let wake: (() => void) | null = null;
  const present = async (): Promise<boolean> => {
    try {
      return await verifierRegistered(o.registry, names);
    } catch {
      return false; // an unreadable registry is not a seeded one; the next look tries again
    }
  };
  const begin = () => o.mode.indexer.start(o.indexerPollMs);
  const started = (async (): Promise<StartOutcome> => {
    if (await present()) {
      begin();
      return "ready";
    }
    const deadline = now() + o.waitMs;
    if (o.waitMs > 0) {
      o.mode.setWaiting(WAITING_FOR_PAYEES);
      o.log(`chain indexer: ${WAITING_FOR_PAYEES}: ${names.verifier} has no eth.fabswarm.hedera-account yet; waiting up to ${Math.round(o.waitMs / 1000)} s before indexing`);
      while (!cancelled && now() < deadline) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, Math.min(checkMs, Math.max(1, deadline - now())));
          wake = () => (clearTimeout(t), resolve());
        });
        wake = null;
        if (cancelled) break;
        if (await present()) {
          o.mode.setWaiting(null);
          begin();
          return "seeded";
        }
      }
      o.mode.setWaiting(null);
      if (cancelled) return "cancelled";
    }
    o.log(
      `chain indexer: starting WITHOUT payee records after ${Math.round(o.waitMs / 1000)} s: ${names.verifier} has no eth.fabswarm.hedera-account in the registry. ` +
        "Payments to payees that are not registered yet will be labelled ignored for good (see /health ignoredMemoTransfers); seed the registry and use a fresh database to relabel them.",
    );
    begin();
    return "timeout";
  })();
  return {
    started,
    cancel() {
      cancelled = true;
      wake?.();
    },
  };
}
