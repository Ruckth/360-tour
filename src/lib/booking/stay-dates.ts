import { useSyncExternalStore } from "react";
import { MAX_STAY_NIGHTS } from "convex/shared/dates";
import { resortTodayIso } from "convex/shared/time";
import { nightsBetweenIso } from "@/lib/booking/dates";
import { withSearch } from "@/platform/href";

/** The stay dates a guest picked on this tab, so villa cards and booking links don't ask for them again. */
export type StayDates = { checkIn: string; checkOut: string };

const KEY = "stay-dates";
const NONE: StayDates = { checkIn: "", checkOut: "" };
const listeners = new Set<() => void>();
/** Kept in memory too, for a browser that won't keep it in sessionStorage. */
let memory = "";
let parsed: { raw: string; today: string; value: StayDates } | null = null;

function stored() {
  try {
    return window.sessionStorage.getItem(KEY) ?? "";
  } catch {
    return memory;
  }
}

const isDay = (value: unknown, from: string) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= from;

export function readStayDates(): StayDates {
  const raw = stored();
  const today = resortTodayIso();
  if (parsed?.raw === raw && parsed.today === today) return parsed.value;
  let value = NONE;
  try {
    const { checkIn, checkOut } = JSON.parse(raw) as StayDates;
    // Dates that have passed are forgotten.
    // A check-out past the longest stay is dropped, as booking drops it.
    if (isDay(checkIn, today)) value = { checkIn, checkOut: isDay(checkOut, checkIn) && checkOut > checkIn && nightsBetweenIso(checkIn, checkOut) <= MAX_STAY_NIGHTS ? checkOut : "" };
  } catch {
    // Nothing kept, or not ours.
  }
  parsed = { raw, today, value };
  return value;
}

export function saveStayDates(dates: StayDates) {
  memory = dates.checkIn ? JSON.stringify(dates) : "";
  try {
    if (memory) window.sessionStorage.setItem(KEY, memory);
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Private browsing: the copy in memory still carries them within this visit.
  }
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Empty on the server and while hydrating, so the shared page is the same for everyone. */
export function useStayDates(): StayDates {
  return useSyncExternalStore(subscribe, readStayDates, () => NONE);
}

/** The booking page for a villa, carrying the dates already picked. */
export function villaBookingPath(unit: string, { checkIn, checkOut }: StayDates) {
  const params = new URLSearchParams({ unit, ...(checkIn && checkOut ? { checkin: checkIn, checkout: checkOut } : {}) });
  return withSearch("/booking", params.toString());
}
