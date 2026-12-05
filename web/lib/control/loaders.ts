// What the /control page reads besides the job itself: which services are up, what the designers did last, the
// latest jobs and the client's balance. All of it read-only, from the API and from short GET /health probes.
import type { JobView } from "@fabswarm/core";
import type { Api, ChainInfo } from "../api.ts";
import { RECORD, verifierName } from "../keys.ts";
import { lastSeq } from "../events.ts";
import { loadNameBook, normalizeAccount } from "../names.ts";
import { buildTargets, checkAll, designerActivity, serviceActivity, type DesignerSeen, type ServiceStatus } from "./health.ts";

export interface Overview {
  services: ServiceStatus[];
  designers: DesignerSeen[];
  recentJobs: JobView[];
  clientBalance: number | null; // null in chain mode: the money is on the chain, not on the local ledger
  chain: ChainInfo | null;
  lastSeq: number;
}

export function createControlLoaders(api: Api, cfg: { rootName: string; apiUrl: string }, fetchImpl: typeof fetch = fetch) {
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
      return {
        services,
        designers: designerActivity(events, book, o.nowSec),
        recentJobs: jobs.slice(0, 8),
        clientBalance: mine === null || chain ? null : (balances.find((b) => normalizeAccount(b.address) === mine)?.balance ?? 0),
        chain,
        lastSeq: lastSeq(events),
      };
    },
  };
}
