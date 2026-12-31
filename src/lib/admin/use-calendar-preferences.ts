import { api } from "convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import { useMutation } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CalendarColorBy, CalendarDensity, CalendarSurface } from "convex/shared/calendarColors";
import { useStoredState } from "@/lib/use-stored-state";
import { errorText } from "@/shared/format/errors";
import { useHeldAuth } from "@/lib/react/held-session";
import { useKeptQuery } from "@/shared/convex/kept-queries";

type Changes = Omit<FunctionArgs<typeof api.settings.calendarPreferences.update>, "calendar">;
export type CalendarPreferences = {
  view?: NonNullable<Changes["view"]>;
  colorBy: CalendarColorBy;
  density: CalendarDensity;
  columnOrder: string[];
  hiddenColumns: string[];
};

const DEFAULT_CALENDAR_PREFERENCES: CalendarPreferences = { colorBy: "status", density: "comfortable", columnOrder: [], hiddenColumns: [] };

/** Hour height per zoom in the day, week and column views (read by the vendored time grids, and by the spa week for its rows). */
export const DENSITY_CLASS: Record<CalendarDensity, string> = {
  compact: "[--ec-hour-height-override:2.75rem]",
  comfortable: "[--ec-hour-height-override:4rem]",
  spacious: "[--ec-hour-height-override:6rem]",
};

/** Only a well-formed stored row counts; anything else (an unloaded or mocked query) means none. */
function asChanges(value: unknown): Changes | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { view, colorBy, density, columnOrder, hiddenColumns } = value as Record<string, unknown>;
  const ids = columnIds;
  return {
    ...(typeof view === "string" ? { view: view as Changes["view"] } : {}),
    ...(typeof colorBy === "string" ? { colorBy: colorBy as CalendarColorBy } : {}),
    ...(typeof density === "string" ? { density: density as CalendarDensity } : {}),
    ...(ids(columnOrder) ? { columnOrder: ids(columnOrder) } : {}),
    ...(ids(hiddenColumns) ? { hiddenColumns: ids(hiddenColumns) } : {}),
  };
}

function parse(json: string) {
  try {
    return asChanges(JSON.parse(json));
  } catch {
    return null;
  }
}

/** Strings only, short enough to be ids: a cached copy on this device is untrusted. */
function columnIds(list: unknown) {
  return Array.isArray(list) ? [...new Set(list.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 64))] : undefined;
}

const layoutKey = (userId: string, calendar: CalendarSurface) => `admin.calendar.layout:${import.meta.env.VITE_CONVEX_URL ?? ""}:${userId}:${calendar}`;
/** The view this account last used on this device, for asking about its days before the calendar opens. */
export function rememberedView(userId: string | null | undefined, calendar: CalendarSurface) {
  try {
    return userId ? parse(window.localStorage.getItem(layoutKey(userId, calendar)) ?? "")?.view : undefined;
  } catch {
    return undefined;
  }
}

type Op = { kind: "patch"; changes: Changes } | { kind: "reset" };

/** Pending edits applied in the order they were made over the saved layout. A reset clears all fields. */
export function applyOps(base: Changes, ops: readonly Op[]): Changes {
  return ops.reduce<Changes>((state, op) => (op.kind === "reset" ? {} : { ...state, ...op.changes }), base);
}

/**
 * Values this browser kept before layouts moved to the account (view and hidden staff per device),
 * plus an earlier email-keyed cache. They are never imported, since the browser can be shared;
 * they are removed once so they can't linger.
 */
const RETIRED_KEYS = [/^admin\.staff\.view$/, /^admin\.staff\.hiddenStaff(:|$)/, /^admin\.hotel\.view$/, /^admin\.calendar\.preferences:(staff|hotel):/];
function clearRetiredCalendarKeys() {
  try {
    const keys = Array.from({ length: window.localStorage.length }, (_, index) => window.localStorage.key(index) ?? "");
    for (const key of keys) if (RETIRED_KEYS.some((pattern) => pattern.test(key))) window.localStorage.removeItem(key);
  } catch {
    // Storage blocked: nothing was kept either.
  }
}

/**
 * This person's layout for one calendar, saved in Convex so it follows them to every device.
 *
 * - Edits apply at once (optimistically) as an ordered queue over the saved row; each write sends only
 *   the fields it changed, so a quick series never re-sends an older value. A failed write drops out of
 *   the queue, which rolls it back.
 * - Nothing is written, and the controls that write are meant to stay disabled, until the account's
 *   row has loaded (`ready`).
 * - A copy of the row paints the last known layout before the query answers. It is keyed to the Clerk
 *   user id and the Convex deployment, so another person, a re-created identity with the same email, or
 *   another deployment on this browser never sees it.
 */
export function useCalendarPreferences(calendar: CalendarSurface) {
  const { userId } = useHeldAuth();
  const server = useKeptQuery(api.settings.calendarPreferences.get, { calendar });
  const save = useMutation(api.settings.calendarPreferences.update);
  const clear = useMutation(api.settings.calendarPreferences.reset);
  const cacheKey = userId ? layoutKey(userId, calendar) : "";
  const [cached, setCached] = useStoredState(cacheKey || "admin.calendar.layout:none", "");
  const [ops, setOps] = useState<Array<Op & { id: number }>>([]);
  const nextId = useRef(0);
  const [error, setError] = useState("");

  useEffect(clearRetiredCalendarKeys, []);
  const loaded = server === undefined ? undefined : asChanges(server);
  const loadedJson = loaded === undefined ? undefined : loaded ? JSON.stringify(loaded) : "";
  useEffect(() => {
    if (cacheKey && loadedJson !== undefined) setCached(loadedJson);
  }, [cacheKey, loadedJson, setCached]);

  // Saved row, else (still loading) this identity's cached copy, else the defaults.
  const baseJson = loadedJson ?? (cacheKey ? cached : "");
  const base = useMemo(() => (baseJson ? parse(baseJson) : null) ?? {}, [baseJson]);
  const ready = server !== undefined;

  const preferences = useMemo<CalendarPreferences>(() => {
    const state = applyOps(base, ops);
    return {
      view: state.view,
      colorBy: state.colorBy ?? DEFAULT_CALENDAR_PREFERENCES.colorBy,
      density: state.density ?? DEFAULT_CALENDAR_PREFERENCES.density,
      columnOrder: columnIds(state.columnOrder) ?? [],
      hiddenColumns: columnIds(state.hiddenColumns) ?? [],
    };
  }, [base, ops]);

  const run = useCallback(async (op: Op, write: () => Promise<unknown>) => {
    const id = nextId.current++;
    setError("");
    setOps((current) => [...current, { ...op, id }]);
    try {
      await write();
    } catch (err) {
      setError(errorText(err, "Could not save your calendar layout. Try again."));
    } finally {
      // The query already holds a saved write when its mutation settles; a failed one simply drops out.
      setOps((current) => current.filter((item) => item.id !== id));
    }
  }, []);

  const update = useCallback((changes: Changes) => {
    if (ready) void run({ kind: "patch", changes }, () => save({ calendar, ...changes }));
  }, [calendar, ready, run, save]);

  const reset = useCallback(() => {
    if (ready) void run({ kind: "reset" }, () => clear({ calendar }));
  }, [calendar, clear, ready, run]);

  const customised = preferences.view !== undefined || preferences.colorBy !== DEFAULT_CALENDAR_PREFERENCES.colorBy ||
    preferences.density !== DEFAULT_CALENDAR_PREFERENCES.density || preferences.columnOrder.length > 0 || preferences.hiddenColumns.length > 0;
  return { preferences, update, reset, error, customised, ready };
}
