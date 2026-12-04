// A scripted real machine for the manufacturer tests. print() walks planning -> printing -> photo -> done, reporting each through
// ctx.onProgress, and can be held at any stage (a hold that is never released is a process that died there).
import type { Hex } from "@fabswarm/core";
import type { Machine, MachineProgress, PrintContext } from "../src/app.ts";

export const PHOTO: Hex = `0x${"ee".repeat(32)}`;
export const PHOTO2: Hex = `0x${"dd".repeat(32)}`;

interface Deferred { promise: Promise<void>; resolve: () => void }
const deferred = (): Deferred => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

export type Stage = "planning" | "printing" | "photo" | "done";

export class FakeMachine implements Machine {
  prints: { jobId: number; ctx: PrintContext; fab: { name: string; bytes: Uint8Array }[] }[] = [];
  photos: { jobId: number }[] = [];
  holds = new Set<string>();
  fail: Error | null = null;
  reportProgress = true;
  result: Hex = PHOTO;
  takePhoto?: (ctx: PrintContext) => Promise<Hex>;
  active = 0;
  maxActive = 0;
  // runs synchronously right after onProgress returned for a stage (to look at what was durable by then)
  afterProgress: (stage: Stage, jobId: number) => void = () => {};
  private reachedAt = new Map<string, Deferred>();
  private proceedAt = new Map<string, Deferred>();

  constructor(opts: { photo?: boolean } = {}) {
    if (opts.photo) {
      this.takePhoto = async (ctx) => {
        this.photos.push({ jobId: ctx.jobId });
        await this.at(`photo-only:${ctx.jobId}`);
        return this.result;
      };
    }
  }

  private d(map: Map<string, Deferred>, key: string): Deferred {
    let x = map.get(key);
    if (!x) map.set(key, (x = deferred()));
    return x;
  }
  reached(stage: string): Promise<void> {
    return this.d(this.reachedAt, stage).promise;
  }
  release(stage: string): void {
    this.holds.delete(stage);
    this.d(this.proceedAt, stage).resolve();
  }
  private async at(stage: string): Promise<void> {
    this.d(this.reachedAt, stage).resolve();
    if (this.holds.has(stage)) await this.d(this.proceedAt, stage).promise;
  }
  private report(ctx: PrintContext, stage: Stage, p: Partial<MachineProgress> = {}): void {
    if (!this.reportProgress) return;
    ctx.onProgress?.({ phase: stage, opIndex: 0, opCount: 1, acked: 0, total: 0, ...p });
    this.afterProgress(stage, ctx.jobId);
  }

  async print(fab: { name: string; bytes: Uint8Array }[], ctx: PrintContext): Promise<Hex> {
    this.prints.push({ jobId: ctx.jobId, ctx, fab });
    this.maxActive = Math.max(this.maxActive, ++this.active);
    try {
      this.report(ctx, "planning");
      await this.at(`planning:${ctx.jobId}`);
      this.report(ctx, "printing", { op: "back", acked: 5, total: 10 });
      await this.at(`printing:${ctx.jobId}`);
      if (this.fail) throw this.fail;
      this.report(ctx, "photo", { acked: 10, total: 10 });
      await this.at(`photo:${ctx.jobId}`);
      this.report(ctx, "done");
      return this.result;
    } finally {
      this.active--;
    }
  }
}
