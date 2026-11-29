"use client";

import { api } from "convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CalendarColorBy, CalendarDensity, CalendarSurface } from "convex/shared/calendarColors";
import { useStoredState } from "@/lib/use-stored-state";
import { errorText } from "@/lib/staff-bookings";
import { useStaffAccess } from "@/components/admin/staff-access";

type Changes = Omit<FunctionArgs<typeof api.settings.calendarPreferences.update>, "calendar" | "seed">;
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

/** Strings only, short enough to be ids: legacy device values are untrusted. */
function columnIds(list: unknown) {
  return Array.isArray(list) ? [...new Set(list.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 64))] : undefined;
}

type Op = { kind: "patch"; changes: Changes } | { kind: "reset" };

/** Pending edits applied in the order they were made over the saved layout. A reset clears all fields. */
export function applyOps(base: Changes, ops: readonly Op[]): Changes {
  return ops.reduce<Changes>((state, op) => (op.kind === "reset" ? {} : { ...state, ...op.changes }), base);
}

/**
 * This person's layout for one calendar, saved in Convex so it follows them to every device.
 *
 * - Edits apply at once (optimistically) as an ordered queue over the saved row; each write sends only
 *   the fields it changed, so a quick series never re-sends an older value. A failed write drops out of
 *   the queue, which rolls it back.
 * - Nothing is written until the account's row has loaded (`ready`), so a layout shown from a cache can
 *   never be saved into another account.
 * - A copy of the row, keyed to the signed-in email, paints the last known layout before the query
 *   answers. Another person on the same browser never sees it.
 * - `legacy` is what this device remembered before preferences moved to the account. It shows until the
 *   first save and is sent as a seed that the server applies only when it creates the row.
 */
export function useCalendarPreferences(calendar: CalendarSurface, legacy: Changes = {}) {
  const email = useStaffAccess().email;
  const server = useQuery(api.settings.calendarPreferences.get, { calendar });
  const save = useMutation(api.settings.calendarPreferences.update);
  const clear = useMutation(api.settings.calendarPreferences.reset);
  const [cached, setCached] = useStoredState(`admin.calendar.preferences:${calendar}:${email ?? ""}`, "");
  const [ops, setOps] = useState<Array<Op & { id: number }>>([]);
  const nextId = useRef(0);
  const [error, setError] = useState("");

  const loaded = server === undefined ? undefined : asChanges(server);
  const loadedJson = loaded === undefined ? undefined : loaded ? JSON.stringify(loaded) : "";
  useEffect(() => {
    if (email && loadedJson !== undefined) setCached(loadedJson);
  }, [email, loadedJson, setCached]);

  const legacyJson = JSON.stringify({
    ...(legacy.view ? { view: legacy.view } : {}),
    ...(columnIds(legacy.hiddenColumns)?.length ? { hiddenColumns: columnIds(legacy.hiddenColumns) } : {}),
  });
  // Saved row, else (still loading) this account's cached copy, else (never saved) this device's old values.
  const baseJson = loadedJson ?? (email ? cached : "");
  const base = useMemo(() => (baseJson ? parse(baseJson) : null) ?? (JSON.parse(legacyJson) as Changes), [baseJson, legacyJson]);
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
    if (!ready) return;
    const seed = server === null ? (JSON.parse(legacyJson) as Changes) : undefined;
    void run({ kind: "patch", changes }, () => save({ calendar, ...changes, ...(seed && Object.keys(seed).length ? { seed } : {}) }));
  }, [calendar, legacyJson, ready, run, save, server]);

  const reset = useCallback(() => {
    if (!ready) return;
    void run({ kind: "reset" }, () => clear({ calendar }));
  }, [calendar, clear, ready, run]);

  const customised = preferences.view !== undefined || preferences.colorBy !== DEFAULT_CALENDAR_PREFERENCES.colorBy ||
    preferences.density !== DEFAULT_CALENDAR_PREFERENCES.density || preferences.columnOrder.length > 0 || preferences.hiddenColumns.length > 0;
  return { preferences, update, reset, error, customised, ready };
}
