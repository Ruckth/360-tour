/**
 * W1a remember-me for the booking form: opt-in only (the guest ticks it, and only while the
 * `rememberGuestDetails` switch is on), with a notice, a Forget me action and a fixed retention.
 * It keeps the guest's name, email and phone on this device and nothing else: never payment data,
 * booking links or access tokens. Storage can be missing or blocked, so every access is guarded.
 */

import { REMEMBER_ME_DAYS } from "convex/shared/guestPolicy";

export const GUEST_MEMORY_KEY = "guest-details:v1";
/** Remembered details are dropped this long after the guest last chose to save them (the notice and privacy page say the same days). */
export const GUEST_MEMORY_RETENTION_MS = REMEMBER_ME_DAYS * 24 * 60 * 60 * 1000;

export type RememberedGuest = { name: string; email: string; phone: string };

const LIMITS: Record<keyof RememberedGuest, number> = { name: 120, email: 254, phone: 32 };

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Only the three contact fields, as short plain strings; anything else is dropped. */
function clean(details: Partial<Record<keyof RememberedGuest, unknown>>): RememberedGuest | null {
  const out = {} as RememberedGuest;
  for (const field of Object.keys(LIMITS) as (keyof RememberedGuest)[]) {
    const value = details[field];
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (text.length > LIMITS[field]) return null;
    out[field] = text;
  }
  return out.name || out.email || out.phone ? out : null;
}

/** Saves the details after the guest opted in. Returns false when the device keeps nothing. */
export function rememberGuest(details: RememberedGuest, now = Date.now()) {
  const value = clean(details);
  const store = storage();
  if (!value || !store) return false;
  try {
    store.setItem(GUEST_MEMORY_KEY, JSON.stringify({ ...value, savedAt: now }));
    return true;
  } catch {
    return false;
  }
}

/** The remembered details, or null when none are kept, they expired or they look tampered with. */
export function recallGuest(now = Date.now()): RememberedGuest | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(GUEST_MEMORY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const savedAt = parsed.savedAt;
    const value = clean(parsed);
    if (typeof savedAt !== "number" || savedAt > now || now - savedAt >= GUEST_MEMORY_RETENTION_MS || !value) {
      store.removeItem(GUEST_MEMORY_KEY);
      return null;
    }
    return value;
  } catch {
    forgetGuest();
    return null;
  }
}

/** Forget me: removes everything this feature kept on the device. */
export function forgetGuest() {
  try {
    storage()?.removeItem(GUEST_MEMORY_KEY);
  } catch {
    // Nothing to forget when storage is blocked.
  }
}
