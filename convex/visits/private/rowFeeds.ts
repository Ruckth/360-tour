/**
 * Newest-first index ranges read a row at a time, so a list that needs only its newest rows stops reading
 * once it has them. One feed per range; a feed gives at most `cap` rows, as `.take(cap)` would.
 */
export type RowFeed<T> = {
  /** The next row not taken yet; null when the range or the cap is used up. */
  next: T | null;
  /** Takes `next` and reads the one after it. `last`: it was the cap's last row, so older rows are not looked at. */
  take(): Promise<{ row: T; last: boolean }>;
  close(): Promise<void>;
};

export async function rowFeed<T>(range: AsyncIterable<T>, cap: number): Promise<RowFeed<T>> {
  const rows = range[Symbol.asyncIterator]();
  let read = 0;
  const pull = async () => {
    if (read === cap) return null;
    const step = await rows.next();
    if (step.done) return null;
    read++;
    return step.value;
  };
  const feed: RowFeed<T> = {
    next: await pull(),
    async take() {
      const row = feed.next!; // invariant-only: callers look at `next` first
      const last = read === cap;
      feed.next = await pull();
      return { row, last };
    },
    async close() { await rows.return?.(); },
  };
  return feed;
}
