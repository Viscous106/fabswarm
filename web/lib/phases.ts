// The job's states (HLD 6.9) as a strip: where the job is, and when each window closes.
import type { JobView } from "@fabswarm/core";

export interface Phase {
  name: string;
  closes: number | null; // unix seconds: the deadline that ends this window, where there is one
  status: "passed" | "current" | "upcoming";
}

const PATH = ["Commit", "Reveal", "Scoring", "Finalized", "Printing", "Done"] as const;

export function phases(job: JobView): Phase[] {
  const closes = [job.commitDl, job.revealDl, job.scoreDl, null, null, null];
  const names: string[] = job.state === "Refunded" ? ["Commit", "Reveal", "Scoring", "Refunded"] : [...PATH];
  const current = job.state === "Refunded" ? 3 : PATH.indexOf(job.state as (typeof PATH)[number]);
  return names.map((name, i) => ({
    name,
    closes: closes[i] ?? null,
    status: i < current ? "passed" : i === current ? "current" : "upcoming",
  }));
}
