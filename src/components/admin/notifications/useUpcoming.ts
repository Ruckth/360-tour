import { api } from "convex/_generated/api";
import type { NotificationConfig } from "convex/shared/notifications/types";
import { usePaginatedQuery } from "convex/react";
import { useEffect } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";

const PAGE = { initialNumItems: 50 };

export type Coming = { message: keyof NotificationConfig["messages"]; at: number | null; planned: number | null; note: string | null };
/** `person`: the server's key for one guest, so two with the same name count as two. */
export type ComingGuest = { key: string; person: string; guest: string; broken: boolean; messages: Coming[] };

/**
 * Who gets what in the next 7 days, read to the end: stays that arrive, stays that leave and appointments.
 * `draft`: with settings not saved yet. `undefined` while it loads.
 */
export function useUpcoming(on: boolean, draft?: NotificationConfig): ComingGuest[] | undefined {
  const args = useForReach(draft ? { draft } : {});
  const arrivals = usePaginatedQuery(api.notifications.admin.upcoming, on ? { ...args, about: "arrival" as const } : "skip", PAGE);
  const departures = usePaginatedQuery(api.notifications.admin.upcoming, on ? { ...args, about: "departure" as const } : "skip", PAGE);
  const appointments = usePaginatedQuery(api.notifications.admin.upcoming, on ? { ...args, about: "appointment" as const } : "skip", PAGE);
  const reads = [arrivals, departures, appointments];
  useEffect(() => {
    for (const read of reads) if (read.status === "CanLoadMore") read.loadMore(PAGE.initialNumItems);
  });
  if (!on || reads.some((read) => read.status !== "Exhausted")) return undefined;
  return reads.flatMap((read) => read.results).map((row) => ({
    key: "bookingId" in row && !("appointmentId" in row) ? String(row.bookingId) : String((row as { appointmentId: string }).appointmentId),
    person: row.person,
    guest: row.guestName,
    /** null: something on this booking is broken, and its timed messages don't go. */
    broken: row.messages === null,
    messages: (row.messages ?? []) as Coming[],
  }));
}

export function totals(rows: readonly ComingGuest[]) {
  const sending = rows.map((row) => ({ ...row, messages: row.messages.filter((message) => message.at !== null) })).filter((row) => row.messages.length);
  return { messages: sending.reduce((sum, row) => sum + row.messages.length, 0), guests: new Set(sending.map((row) => row.person)).size };
}

/** How many guests get something else, or at another time, with `after` than with `before`. */
export function touched(before: readonly ComingGuest[], after: readonly ComingGuest[]) {
  const byGuest = (rows: readonly ComingGuest[]) => {
    const map = new Map<string, string[]>();
    for (const row of rows) {
      for (const { message, at } of row.messages) if (at !== null) map.set(row.person, [...(map.get(row.person) ?? []), `${row.key}:${message}:${at}`]);
    }
    return new Map([...map].map(([guest, list]) => [guest, list.sort().join()]));
  };
  const was = byGuest(before), is = byGuest(after);
  return [...new Set([...was.keys(), ...is.keys()])].filter((guest) => was.get(guest) !== is.get(guest)).length;
}
