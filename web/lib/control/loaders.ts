// What the /control page reads besides the job itself: which services are up, what the designers did last, the
// latest jobs and the client's balance. All of it read-only, from the API and from short GET /health probes.
import type { JobView } from "@fabswarm/core";
import type { Api, ChainInfo } from "../api.ts";
import type { ChainBalances } from "../chainBalances.ts";
import { RECORD, verifierName } from "../keys.ts";
import { lastSeq } from "../events.ts";
import { loadNameBook, normalizeAccount } from "../names.ts";
import { buildTargets, checkAll, designerActivity, serviceActivity, type DesignerSeen, type ServiceStatus } from "./health.ts";

export interface Overview {
  services: ServiceStatus[];
  designers: DesignerSeen[];
  recentJobs: JobView[];
  // The client's balance in tinybars: from the local ledger in phase 1; in chain mode read from the chain itself (the same reader
  // /flow uses) when this server has one. null when it cannot be known (no reader, or the node did not answer: see clientBalanceNote).
  clientBalance: number | null;
  clientBalanceNote: string | null;
  chain: ChainInfo | null;
  lastSeq: number;
}

export function createControlLoaders(api: Api, cfg: { rootName: string; apiUrl: string; chainBalances?: ChainBalances | null }, fetchImpl: typeof fetch = fetch) {
  return {
    async loadOverview(o: { nowSec: number; clientAddress: string | null }): Promise<Overview> {
      const chain = await api.chain();
      const [book, events, jobs, balances] = await Promise.all([
        loadNameBook({ getText: api.text, getAddress: api.address }, cfg.rootName, { escrowAddresses: chain ? [chain.contract] : [] }),
        api.events(),
        api.listJobs(),
        chain ? Promise.resolve([]) : api.balances().catch(() => []),
      ]);
      const names = [verifierName(cfg.rootName), ...book.records.filter((r) => r.role === "manufacturer").map((r) => r.name)];
      const endpoints: Record<string, string | null> = {};
      await Promise.all(names.map(async (n) => void (endpoints[n] = await api.text(n, RECORD.endpoint))));
      const seen = serviceActivity(events, book, verifierName(cfg.rootName));
      const services = (await checkAll(buildTargets({ apiUrl: cfg.apiUrl, book, endpoints, rootName: cfg.rootName }), fetchImpl)).map((s) => ({ ...s, seen: seen.get(s.id) ?? null }));
      const mine = o.clientAddress === null ? null : normalizeAccount(o.clientAddress);
      let clientBalance: number | null = null;
      let clientBalanceNote: string | null = null;
      if (mine !== null && !chain) clientBalance = balances.find((b) => normalizeAccount(b.address) === mine)?.balance ?? 0;
      else if (mine !== null && chain && cfg.chainBalances) {
        try {
          clientBalance = (await cfg.chainBalances([mine], chain)).balances[0]?.balance ?? 0;
        } catch (e) {
          clientBalanceNote = e instanceof Error ? e.message : "the chain node did not answer the balance query";
        }
      }
      return {
        services,
        designers: designerActivity(events, book, o.nowSec),
        recentJobs: jobs.slice(0, 8),
        clientBalance,
        clientBalanceNote,
        chain,
        lastSeq: lastSeq(events),
      };
    },
  };
}
