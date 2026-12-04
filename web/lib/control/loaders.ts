// What the /control page reads besides the job itself: which services are up, what the designers did last, the
// latest jobs and the client's balance. All of it read-only, from the API and from short GET /health probes.
import type { JobView } from "@pcbx/core";
import type { Api } from "../api.ts";
import { RECORD, verifierName } from "../keys.ts";
import { lastSeq } from "../events.ts";
import { loadNameBook, normalizeAccount } from "../names.ts";
import { buildTargets, checkAll, designerActivity, type DesignerSeen, type ServiceStatus } from "./health.ts";

export interface Overview {
  services: ServiceStatus[];
  designers: DesignerSeen[];
  recentJobs: JobView[];
  clientBalance: number | null;
  lastSeq: number;
}

export function createControlLoaders(api: Api, cfg: { rootName: string; apiUrl: string }, fetchImpl: typeof fetch = fetch) {
  return {
    async loadOverview(o: { nowSec: number; clientAddress: string | null }): Promise<Overview> {
      const [book, events, jobs, balances] = await Promise.all([
        loadNameBook({ getText: api.text, getAddress: api.address }, cfg.rootName),
        api.events(),
        api.listJobs(),
        api.balances().catch(() => []),
      ]);
      const names = [verifierName(cfg.rootName), ...book.records.filter((r) => r.role === "manufacturer").map((r) => r.name)];
      const endpoints: Record<string, string | null> = {};
      await Promise.all(names.map(async (n) => void (endpoints[n] = await api.text(n, RECORD.endpoint))));
      const services = await checkAll(buildTargets({ apiUrl: cfg.apiUrl, book, endpoints, rootName: cfg.rootName }), fetchImpl);
      const mine = o.clientAddress === null ? null : normalizeAccount(o.clientAddress);
      return {
        services,
        designers: designerActivity(events, book, o.nowSec),
        recentJobs: jobs.slice(0, 8),
        clientBalance: mine === null ? null : (balances.find((b) => normalizeAccount(b.address) === mine)?.balance ?? 0),
        lastSeq: lastSeq(events),
      };
    },
  };
}
