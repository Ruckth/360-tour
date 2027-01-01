import { isSupportedCountry } from "libphonenumber-js/min";
import { DRAFT_KEY, dropDraft } from "./drop-draft";
import type { GuestPhoneDraft } from "./guest-phone";

/**
 * What a guest has filled in on the booking form, for a refresh: kept in this browser tab only
 * (sessionStorage), for two hours after the last change, and dropped once the booking is written or they
 * sign out. Never the terms they agreed to, a payment, a booking's link, or what came from their account:
 * `account` only says whose sign-in the typed part was next to. It all belongs to one visit of the form
 * (its history entries), so on a shared browser the next guest starts empty.
 * Storage can be missing or blocked: then a refresh starts empty, as it did.
 */
const KEPT_MS = 2 * 60 * 60 * 1000;

export type DraftStay = { property: string; checkIn: string; checkOut: string; adults: number; children: number };
type DraftGuest = { name: string; email: string; phone: GuestPhoneDraft };
/** The contact as typed. `account`: they were signed in (`accountTag`), and only that account gets it back. */
export type DraftContact = { guest: DraftGuest; account?: string };

/** Tells two accounts apart in this tab without keeping either's address. */
export function accountTag(email: string): string {
  let hash = 0x811c9dc5;
  for (const char of email.trim().toLowerCase()) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return hash.toString(36);
}

export function keepDraft(visit: string, stay: DraftStay, { guest, account }: DraftContact) {
  try {
    window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ visit, stay, guest, account, savedAt: Date.now() }));
  } catch {
    // Blocked or full: nothing is kept.
  }
}

const text = (value: unknown) => typeof value === "string" && value.length <= 200;
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const isStay = (stay?: DraftStay) => [stay?.property, stay?.checkIn, stay?.checkOut].every(text) && count(stay?.adults) && count(stay?.children);
export const isGuest = (guest?: DraftGuest) =>
  [guest?.name, guest?.email, guest?.phone?.text].every(text) && text(guest?.phone.country) && isSupportedCountry(guest!.phone.country);

/** The stay and the contact filled in on this `visit` of the form. */
export function readDraft(visit: string): { stay?: DraftStay; contact?: DraftContact } {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(DRAFT_KEY) ?? "{}") as { visit?: string; stay?: DraftStay; guest?: DraftGuest; account?: string; savedAt?: number };
    const age = Date.now() - (kept.savedAt ?? 0);
    if (age >= 0 && age < KEPT_MS && isStay(kept.stay) && isGuest(kept.guest) && (kept.account === undefined || text(kept.account))) {
      return kept.visit === visit ? { stay: kept.stay, contact: { guest: kept.guest!, account: kept.account } } : {};
    }
  } catch {
    // Unreadable: dropped below.
  }
  dropDraft();
  return {};
}
