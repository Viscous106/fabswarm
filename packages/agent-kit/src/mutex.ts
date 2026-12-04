// An in-process, per-key queue: callers with the same key run one after another, in call order. Used to serialise
// the check-then-write sequences that span an await (commit_layout for one job), where two parallel MCP tool calls
// would otherwise both pass the check.
const tails = new Map<string, Promise<unknown>>();

export function withKeyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (tails.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}
