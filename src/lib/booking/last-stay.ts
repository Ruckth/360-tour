import { useSyncExternalStore } from "react";
import { resortTodayIso } from "convex/shared/time";

/**
 * The villa and dates a guest last looked at, kept on this device so a return visit can offer them again.
 * Villa and dates only, nothing about the guest. Gone once the arrival has passed, once booked, or when closed.
 */
export type LastStay = { unit: string; checkIn: string; checkOut: string };

const KEY = "last-stay:v1";
const listeners = new Set<() => void>();
let parsed: { raw: string; today: string; value: LastStay | null } | null = null;

function write(value: string) {
  try {
    if (value) window.localStorage.setItem(KEY, value);
    else window.localStorage.removeItem(KEY);
  } catch {
    // Blocked or full: a return visit just starts fresh.
  }
  listeners.forEach((listener) => listener());
}

export function saveLastStay({ unit, checkIn, checkOut }: LastStay) {
  if (unit && checkIn && checkOut > checkIn) write(JSON.stringify({ unit, checkIn, checkOut }));
}

export const forgetLastStay = () => write("");

const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

export function readLastStay(): LastStay | null {
  let raw = "";
  try {
    raw = window.localStorage.getItem(KEY) ?? "";
  } catch {
    return null;
  }
  const today = resortTodayIso();
  if (parsed?.raw === raw && parsed.today === today) return parsed.value;
  let value: LastStay | null = null;
  try {
    const kept = JSON.parse(raw) as LastStay;
    if (typeof kept.unit === "string" && isDay(kept.checkIn) && isDay(kept.checkOut) && kept.checkIn >= today && kept.checkOut > kept.checkIn) value = kept;
  } catch {
    // Nothing kept, or not ours.
  }
  parsed = { raw, today, value };
  return value;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Null on the server and while hydrating. */
export function useLastStay(): LastStay | null {
  return useSyncExternalStore(subscribe, readLastStay, () => null);
}
