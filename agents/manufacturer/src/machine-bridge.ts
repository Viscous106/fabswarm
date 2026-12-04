// Connects a machine driver whose progress callback is fixed when the driver is built (a constructor option, as in
// @fabswarm/machine's GrblMachine) to the per-print context the manufacturer passes to Machine.print. Machine-agnostic: it knows
// nothing about the protocol the driver speaks.
//
//   const bridge = progressBridge();
//   const machine = bridge.wrap(createDriver({ ..., onProgress: bridge.onProgress }));
//
// The driver is given the same context too, so a driver that already reads ctx.onProgress keeps working (it then reports through
// the context directly). Prints and photos are serialized here, as they are on the machine: one board at a time, so the progress
// of the driver always belongs to the print that is running.
import type { Machine, PrintContext } from "./app.ts";

export function progressBridge(): { onProgress: (p: Parameters<NonNullable<PrintContext["onProgress"]>>[0]) => void; wrap(inner: Machine): Machine } {
  let current: PrintContext | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const turn = <T>(ctx: PrintContext, run: () => Promise<T>): Promise<T> => {
    const p = chain.catch(() => {}).then(async () => {
      current = ctx;
      try {
        return await run();
      } finally {
        current = null;
      }
    });
    chain = p;
    return p;
  };
  return {
    onProgress(p) {
      try {
        current?.onProgress?.(p);
      } catch {
        // progress reporting must never stop a print
      }
    },
    wrap(inner) {
      const wrapped: Machine = { print: (fab, ctx) => turn(ctx, () => inner.print(fab, ctx)) };
      if (inner.takePhoto) wrapped.takePhoto = (ctx) => turn(ctx, () => inner.takePhoto!(ctx));
      return wrapped;
    },
  };
}
