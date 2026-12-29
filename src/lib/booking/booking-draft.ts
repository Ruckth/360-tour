import { isSupportedCountry } from "libphonenumber-js/min";
import type { GuestPhoneDraft } from "./guest-phone";

/**
 * What a guest has filled in on the booking form, for a refresh: kept in this browser tab only
 * (sessionStorage), for two hours after the last change, and dropped once the booking is written.
 * Never the terms they agreed to, a payment, or a booking's link. The stay belongs to one visit of the
 * form (its history entries), so another booking link starts with its own; the contact is the tab's.
 * Storage can be missing or blocked: then a refresh starts empty, as it did.
 */
const KEY = "booking-draft:v1";
const KEPT_MS = 2 * 60 * 60 * 1000;

export type DraftStay = { property: string; checkIn: string; checkOut: string; adults: number; children: number };
export type DraftGuest = { name: string; email: string; phone: GuestPhoneDraft };

export function keepDraft(visit: string, stay: DraftStay, guest: DraftGuest) {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify({ visit, stay, guest, savedAt: Date.now() }));
  } catch {
    // Blocked or full: nothing is kept.
  }
}

export function dropDraft() {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
}

const text = (value: unknown) => typeof value === "string" && value.length <= 200;
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const isStay = (stay?: DraftStay) => [stay?.property, stay?.checkIn, stay?.checkOut].every(text) && count(stay?.adults) && count(stay?.children);
const isGuest = (guest?: DraftGuest) =>
  [guest?.name, guest?.email, guest?.phone?.text].every(text) && text(guest?.phone.country) && isSupportedCountry(guest!.phone.country);

/** The contact typed in this tab, and the stay chosen on this `visit` of the form. */
export function readDraft(visit: string): { stay?: DraftStay; guest?: DraftGuest } {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEY) ?? "{}") as { visit?: string; stay?: DraftStay; guest?: DraftGuest; savedAt?: number };
    const age = Date.now() - (kept.savedAt ?? 0);
    if (age >= 0 && age < KEPT_MS && isStay(kept.stay) && isGuest(kept.guest)) return { stay: kept.visit === visit ? kept.stay : undefined, guest: kept.guest };
  } catch {
    // Unreadable: dropped below.
  }
  dropDraft();
  return {};
}
