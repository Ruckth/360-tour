import type { DraftContact } from "./booking-draft";

/**
 * For a guest who wants a second villa for the same nights: the dates and the typed contact, kept in this tab
 * only (sessionStorage) for two hours, never in an address. The booking form reads it only after the guest asks
 * from the confirmation page (`armed`), and takes the contact once. The second booking is its own booking.
 */
export type NextVilla = { bookingId: string; property: string; checkIn: string; checkOut: string; contact: DraftContact; savedAt: number; armed?: boolean };

const KEY = "booking-next-villa:v1";
const KEPT_MS = 2 * 60 * 60 * 1000;

function write(value: NextVilla) {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // Blocked or full: the guest types their details again.
  }
}

export const keepNextVilla = (next: Omit<NextVilla, "savedAt" | "armed">) => write({ ...next, savedAt: Date.now() });

export function readNextVilla(): NextVilla | null {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEY) ?? "null") as NextVilla | null;
    const age = Date.now() - (kept?.savedAt ?? 0);
    return kept && age >= 0 && age < KEPT_MS ? kept : null;
  } catch {
    return null;
  }
}

export function armNextVilla() {
  const kept = readNextVilla();
  if (kept) write({ ...kept, armed: true });
}

export function dropNextVilla() {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
}
