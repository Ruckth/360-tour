type Method = (...args: unknown[]) => unknown;
const REFINES = ['withIndex', 'withSearchIndex', 'order', 'filter'], READS = ['first', 'unique', 'take', 'collect', 'paginate'];
/** How many rows `for await` fetches at once. */
const BATCH = 100;

/**
 * Counts how many reads a Convex handler makes one after another, through a proxy of `ctx.db`: reads asked for in one
 * turn are one wait. That is what a person waits for, where countDb (count-reads.ts) counts what is read.
 */
export function countWaits<T extends object>(db: T) {
  // The clock of a test may be faked by the time a handler runs.
  const later = setTimeout;
  const stats = { waits: 0 };
  let batch: Promise<void> | null = null;
  const turn = () => batch ??= new Promise<void>((resolve) => { later(() => { batch = null; stats.waits++; resolve(); }, 0); });
  const waiting = (run: Method) => async (...args: unknown[]) => { await turn(); return await run(...args); };
  const proxy = <Target extends object>(target: Target, change: (name: string | symbol, method: Method) => Method | undefined): Target => new Proxy(target, {
    get(from, name, receiver) {
      const value: unknown = Reflect.get(from, name, receiver);
      if (typeof value !== 'function') return value;
      const method = value.bind(from) as Method;
      return change(name, method) ?? method;
    },
  });
  const query = (made: unknown): unknown => proxy(made as object, (name, method) => {
    if (REFINES.includes(name as string)) return (...args) => query(method(...args));
    if (READS.includes(name as string)) return waiting(method);
    if (name !== Symbol.asyncIterator) return undefined;
    return () => {
      const rows = method() as AsyncIterator<unknown>;
      let read = 0;
      return { next: async () => { if (read++ % BATCH === 0) await turn(); return await rows.next(); } };
    };
  });
  return { stats, db: proxy(db, (name, method) => name === 'get' ? waiting(method) : name === 'query' ? (...args) => query(method(...args)) : undefined) };
}
