/** Counts what a Convex handler reads and writes, through a proxy of `ctx.db`. `for await` reads are counted row by row. */
const encoder = new TextEncoder();

export function countDb<T extends object>(db: T) {
  const stats = { ranges: 0, documents: 0, bytes: 0, writes: 0 };
  const record = (doc: unknown) => {
    if (doc !== null && doc !== undefined) {
      stats.documents++;
      stats.bytes += encoder.encode(JSON.stringify(doc)).length;
    }
    return doc;
  };
  const wrapQuery = (q: Record<string, unknown>): Record<string, unknown> =>
    new Proxy(q, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        if (prop === 'withIndex' || prop === 'withSearchIndex' || prop === 'order' || prop === 'filter') {
          return (...args: unknown[]) => wrapQuery(value.apply(target, args) as Record<string, unknown>);
        }
        if (prop === 'first' || prop === 'unique') {
          return async (...args: unknown[]) => {
            stats.ranges++;
            return record(await value.apply(target, args));
          };
        }
        if (prop === 'take' || prop === 'collect') {
          return async (...args: unknown[]) => {
            stats.ranges++;
            const rows = (await value.apply(target, args)) as unknown[];
            for (const row of rows) record(row);
            return rows;
          };
        }
        if (prop === 'paginate') {
          return async (...args: unknown[]) => {
            stats.ranges++;
            const res = (await value.apply(target, args)) as { page: unknown[] };
            for (const row of res.page) record(row);
            return res;
          };
        }
        // Streams (filtered lists) read row by row.
        if (prop === Symbol.asyncIterator) {
          return () => {
            stats.ranges++;
            const rows = (value.call(target) as AsyncIterator<unknown>);
            return { next: async () => { const step = await rows.next(); if (!step.done) record(step.value); return step; } };
          };
        }
        return value.bind(target);
      },
    });
  const proxy = new Proxy(db, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      if (prop === 'get') {
        return async (...args: unknown[]) => {
          stats.ranges++;
          return record(await value.apply(target, args));
        };
      }
      if (prop === 'query') {
        return (...args: unknown[]) => wrapQuery(value.apply(target, args) as Record<string, unknown>);
      }
      if (prop === 'insert' || prop === 'patch' || prop === 'replace' || prop === 'delete') {
        return async (...args: unknown[]) => {
          stats.writes++;
          return await value.apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
  return { db: proxy, stats };
}
