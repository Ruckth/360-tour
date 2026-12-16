import { useSyncExternalStore } from "react";

/**
 * A friend's invite, kept in this browser after `/i/<code>` lands on `/?invite=CODE`,
 * for `bookWithinDays` days. The booking page pre-fills it as the coupon; it ends on expiry or when
 * the code is refused (the refusal shows once, then the invite is gone).
 */

export type StoredInvite = { code: string; firstName: string; openedAt: number; bookWithinDays: number };

const KEY = "invite:landing";
const CHANGE = "invite:landing-change";
const DAY_MS = 86_400_000;

function parse(raw: string | null): StoredInvite | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredInvite>;
    if (typeof value.code !== "string" || !/^[A-Z0-9]{3,12}$/.test(value.code)) return null;
    if (typeof value.firstName !== "string" || typeof value.openedAt !== "number" || typeof value.bookWithinDays !== "number") return null;
    return { code: value.code, firstName: value.firstName.slice(0, 40), openedAt: value.openedAt, bookWithinDays: value.bookWithinDays };
  } catch {
    return null;
  }
}

function storage() {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export const inviteEndsAt = (invite: StoredInvite) => invite.openedAt + invite.bookWithinDays * DAY_MS;
/** Whole days left to book, at least 1 while the invite stands. */
export const inviteDaysLeft = (invite: StoredInvite, now = Date.now()) => Math.max(1, Math.ceil((inviteEndsAt(invite) - now) / DAY_MS));

/** The stored invite, or null if missing or expired. */
export function readInvite(now = Date.now()): StoredInvite | null {
  const invite = parse(storage()?.getItem(KEY) ?? null);
  return invite && now < inviteEndsAt(invite) ? invite : null;
}

function notify() {
  window.dispatchEvent(new Event(CHANGE));
}

export function saveInvite(invite: StoredInvite) {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(KEY, JSON.stringify(invite));
  } catch {
    return; // Storage full or blocked: the invite still works as a typed code.
  }
  notify();
}

export function clearInvite() {
  const store = storage();
  if (!store?.getItem(KEY)) return;
  store.removeItem(KEY);
  notify();
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE, onChange);
    window.removeEventListener("storage", onChange);
  };
}

const snapshot = () => storage()?.getItem(KEY) ?? null;

/** The raw stored invite (expired or not), re-read when it changes in this or another tab. */
export function useStoredInviteRaw(): StoredInvite | null {
  return parse(useSyncExternalStore(subscribe, snapshot, () => null));
}
