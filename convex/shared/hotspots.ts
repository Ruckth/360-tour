/** A 360° room's arrows: one comparison and one merge for the server and both arrow editors. Pure. */
export type TourArrow = { id?: string; label: string; targetRoomSlug: string; position: readonly number[] };

const key = (arrow: TourArrow) => JSON.stringify([arrow.id ?? null, arrow.label.trim(), arrow.targetRoomSlug, arrow.position.map(Number)]);

export function sameHotspots(a: readonly TourArrow[], b: readonly TourArrow[]) {
  return a.length === b.length && a.every((arrow, index) => key(arrow) === key(b[index]));
}

/**
 * My unsaved arrows on top of the colleague's saved ones: arrows I added, moved or removed stay as I left
 * them, every other arrow takes their version.
 */
export function mergeHotspots<T extends TourArrow>(base: readonly TourArrow[], mine: readonly T[], theirs: readonly T[]): T[] {
  const byId = (list: readonly TourArrow[]) => new Map(list.flatMap((arrow) => (arrow.id ? [[arrow.id, arrow] as const] : [])));
  const before = byId(base);
  const now = byId(mine);
  const saved = byId(theirs);
  const changed = (arrow: T) => {
    const old = arrow.id ? before.get(arrow.id) : undefined;
    return !old || key(old) !== key(arrow);
  };
  return [
    ...theirs.flatMap((arrow) => {
      if (!arrow.id || !before.has(arrow.id)) return [arrow];
      const local = now.get(arrow.id) as T | undefined;
      if (!local) return [];
      return [changed(local) ? local : arrow];
    }),
    // Mine that they no longer have: new ones, and ones they removed after I changed them.
    ...mine.filter((arrow) => !(arrow.id && saved.has(arrow.id)) && changed(arrow)),
  ];
}
