/**
 * The order "Save and next" follows in Needs a cost: every row the list has shown, by id, in list order. A row leaves
 * the list once it has a cost, whoever entered it, so its place is kept here.
 */
export function extendQueue(queue: readonly string[], listed: readonly { layerId: string }[]): readonly string[] {
  const known = new Set(queue);
  const added = listed.filter((row) => !known.has(row.layerId)).map((row) => row.layerId);
  return added.length ? [...queue, ...added] : queue;
}

/** The first row after `after` that still needs a cost, and how many rows before it stopped needing one meanwhile. */
export function nextInQueue<Row extends { layerId: string }>(queue: readonly string[], listed: readonly Row[], after: string): { next: Row | null; skipped: number } {
  const byId = new Map(listed.map((row) => [row.layerId, row]));
  const start = queue.indexOf(after) + 1;
  for (let index = start; index < queue.length; index++) {
    const next = byId.get(queue[index]);
    if (next) return { next, skipped: index - start };
  }
  return { next: null, skipped: queue.length - start };
}
