import { CALENDAR_COLOR_KEYS, MAX_CALENDAR_COLUMNS, isCalendarColorKey, type CalendarColorBy, type CalendarColorKey } from "convex/shared/calendarColors";

/** The CSS colour of a preset; `--calendar-<key>` switches shade with the theme (src/app.css). */
export const presetColor = (key: CalendarColorKey) => `var(--calendar-${key})`;

/**
 * A stored staff or villa colour as a CSS colour: presets map to their theme token, older hex
 * colours are kept as they are, and anything else (unset, unknown) yields undefined.
 */
export function storedColor(value: string | undefined | null) {
  if (!value) return undefined;
  if (isCalendarColorKey(value)) return presetColor(value);
  return /^#([\da-f]{3}|[\da-f]{6})$/i.test(value) ? value : undefined;
}

/** The colour for the nth item when nothing is stored: the presets in order, then round again. */
export const automaticColor = (index: number) => presetColor(CALENDAR_COLOR_KEYS[((index % CALENDAR_COLOR_KEYS.length) + CALENDAR_COLOR_KEYS.length) % CALENDAR_COLOR_KEYS.length]);

type Colored = { id: string; color?: string | null };

/** One colour per id: the stored colour when set, otherwise the automatic colour for its position. */
export function colorMap(items: readonly Colored[]) {
  return new Map(items.map((item, index) => [item.id, storedColor(item.color) ?? automaticColor(index)]));
}

/**
 * What an event shows for the chosen "Colour by". Status always has a colour, so a service or
 * column without one (deleted, not loaded yet) falls back to the status colour instead of none.
 */
export function eventColor(colorBy: CalendarColorBy, sources: {
  status: string;
  serviceId?: string;
  resourceId?: string;
  services: ReadonlyMap<string, string>;
  resources: ReadonlyMap<string, string>;
}) {
  if (colorBy === "service" && sources.serviceId) return sources.services.get(sources.serviceId) ?? sources.status;
  if (colorBy === "resource" && sources.resourceId) return sources.resources.get(sources.resourceId) ?? sources.status;
  return sources.status;
}

/**
 * Columns in the person's order, without hidden ones. Ids in `order` that no longer exist are
 * ignored; columns not in `order` (added later) keep their usual position after the ordered ones.
 */
export function arrangeColumns<T extends { id: string }>(columns: readonly T[], order: readonly string[] = [], hidden: ReadonlySet<string> = new Set()) {
  const rank = new Map(order.map((id, index) => [id, index]));
  return columns
    .map((column, index) => ({ column, rank: rank.get(column.id) ?? order.length + index }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ column }) => column)
    .filter((column) => !hidden.has(column.id));
}

/** Moves `id` by `step` places (−1 up, +1 down) within the full arranged list and returns the new order. */
export function moveColumn(ids: readonly string[], id: string, step: number) {
  const from = ids.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return [...ids];
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

/** Moves `id` to sit where `targetId` is (drag and drop). */
export function dropColumn(ids: readonly string[], id: string, targetId: string) {
  const to = ids.indexOf(targetId);
  return to < 0 || id === targetId ? [...ids] : moveColumn(ids, id, to - ids.indexOf(id));
}

/**
 * The saved order after the loaded columns were rearranged. Every loaded id is kept, in its new
 * order. Saved ids that aren't loaded now (an archived person, a column outside this date range)
 * keep their slots while the list stays within the server's limit; past it, the absent ids furthest
 * down are dropped first. Loaded ids that were never saved follow at the end.
 */
export function mergeColumnOrder(saved: readonly string[], loadedOrder: readonly string[], limit = MAX_CALENDAR_COLUMNS) {
  const loadedIds = loadedOrder.slice(0, limit);
  const loaded = new Set(loadedIds);
  const full = [...saved, ...loadedIds.filter((id) => !saved.includes(id))];
  const queue = [...loadedIds];
  const merged = full.map((id) => (loaded.has(id) ? queue.shift()! : id));
  let room = limit - loadedIds.length;
  const absentKept = new Set(merged.filter((id) => !loaded.has(id) && room-- > 0));
  return merged.filter((id) => loaded.has(id) || absentKept.has(id));
}
