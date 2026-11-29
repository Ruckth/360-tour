"use client";

import { api } from "convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CalendarColorBy, CalendarDensity, CalendarSurface } from "convex/shared/calendarColors";
import { useStoredState } from "@/lib/use-stored-state";
import { errorText } from "@/lib/staff-bookings";

type Changes = Omit<FunctionArgs<typeof api.settings.calendarPreferences.update>, "calendar">;
export type CalendarPreferences = {
  view?: NonNullable<Changes["view"]>;
  colorBy: CalendarColorBy;
  density: CalendarDensity;
  columnOrder: string[];
  hiddenColumns: string[];
};

export const DEFAULT_CALENDAR_PREFERENCES: CalendarPreferences = { colorBy: "status", density: "comfortable", columnOrder: [], hiddenColumns: [] };

/** Hour height per zoom in the day, week and column views (read by the vendored time grids). */
export const DENSITY_CLASS: Record<CalendarDensity, string> = {
  compact: "[--ec-hour-height-override:2.75rem]",
  comfortable: "[--ec-hour-height-override:4rem]",
  spacious: "[--ec-hour-height-override:6rem]",
};

/** Only a well-formed stored row counts; anything else (an unloaded or mocked query) means none. */
function asChanges(value: unknown): Changes | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { view, colorBy, density, columnOrder, hiddenColumns } = value as Record<string, unknown>;
  const ids = (list: unknown) => (Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : undefined);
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

/**
 * This person's layout for one calendar, saved in Convex so it follows them to every device.
 * Changes apply at once (optimistically) and roll back if the save fails. A copy kept on this
 * device paints the last known layout before the query answers, so a reload doesn't jump.
 * `legacy` is what this device remembered before preferences moved to the account.
 */
export function useCalendarPreferences(calendar: CalendarSurface, legacy: Changes = {}) {
  const server = useQuery(api.settings.calendarPreferences.get, { calendar });
  const save = useMutation(api.settings.calendarPreferences.update);
  const clear = useMutation(api.settings.calendarPreferences.reset);
  const [cached, setCached] = useStoredState(`admin.calendar.preferences:${calendar}`, "");
  const pendingRef = useRef<Changes | null>(null);
  const [pending, setPendingState] = useState<Changes | null>(null);
  const [error, setError] = useState("");
  const inFlight = useRef(0);

  const loaded = server === undefined ? undefined : asChanges(server);
  const loadedJson = loaded === undefined ? undefined : loaded ? JSON.stringify(loaded) : "";
  useEffect(() => {
    if (loadedJson !== undefined) setCached(loadedJson);
  }, [loadedJson, setCached]);

  // Server row, else this device's copy of it, else (never saved) what this device used to remember.
  const baseJson = loadedJson ?? cached;
  const base = useMemo(() => (baseJson ? parse(baseJson) : null), [baseJson]);
  const legacyJson = JSON.stringify(legacy);
  const preferences = useMemo<CalendarPreferences>(() => {
    const stored = base ?? (JSON.parse(legacyJson) as Changes);
    // A key present in `pending` wins even when undefined: that is a reset to the default.
    const value = <K extends keyof Changes>(key: K) => (pending && key in pending ? pending[key] : stored[key]);
    return {
      view: value("view"),
      colorBy: value("colorBy") ?? DEFAULT_CALENDAR_PREFERENCES.colorBy,
      density: value("density") ?? DEFAULT_CALENDAR_PREFERENCES.density,
      columnOrder: value("columnOrder") ?? [],
      hiddenColumns: value("hiddenColumns") ?? [],
    };
  }, [base, legacyJson, pending]);

  const run = useCallback(async (optimistic: Changes, write: () => Promise<unknown>) => {
    setError("");
    pendingRef.current = optimistic;
    setPendingState(optimistic);
    inFlight.current += 1;
    try {
      await write();
    } catch (err) {
      setError(errorText(err, "Could not save your calendar layout. Try again."));
    } finally {
      inFlight.current -= 1;
      // The query holds the saved value once the mutation settles. In a quick series, keep the
      // overrides until the last write settles so the layout never flickers back.
      if (inFlight.current === 0) {
        pendingRef.current = null;
        setPendingState(null);
      }
    }
  }, []);

  const update = useCallback((changes: Changes) => {
    // The first save carries what this device remembered, so nothing it showed is lost.
    const carried = base ?? (JSON.parse(legacyJson) as Changes);
    void run({ ...carried, ...pendingRef.current, ...changes }, () => save({ calendar, ...(base ? {} : carried), ...changes }));
  }, [base, calendar, legacyJson, run, save]);

  const reset = useCallback(() => {
    // Every field back to its default, explicitly: undefined beats the stored and remembered values.
    void run({ view: undefined, colorBy: undefined, density: undefined, columnOrder: undefined, hiddenColumns: undefined }, () => clear({ calendar }));
  }, [calendar, clear, run]);

  const customised = preferences.view !== undefined || preferences.colorBy !== DEFAULT_CALENDAR_PREFERENCES.colorBy ||
    preferences.density !== DEFAULT_CALENDAR_PREFERENCES.density || preferences.columnOrder.length > 0 || preferences.hiddenColumns.length > 0;
  return { preferences, update, reset, error, customised };
}
