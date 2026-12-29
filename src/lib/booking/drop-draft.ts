/** Where the booking form keeps what was filled in (booking-draft.ts). Apart, so signing out loads no phone library. */
export const DRAFT_KEY = "booking-draft:v1";

/** Forgets the kept booking form: it is booked, or whoever filled it in signed out. */
export function dropDraft() {
  try {
    window.sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Nothing was kept.
  }
}
