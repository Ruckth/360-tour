import { useState } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";

/** A note being written. `base`: the revision of the saved note it started from, 0 for none. */
export type NoteDraft = { base: number; quick: string[]; text: string; warn: boolean };

/**
 * Drafts live here, in memory only, so a look at another step loses nothing. Never on the device's
 * storage: these are words about a person.
 */
const drafts = new Map<string, NoteDraft>();

/** A draft belongs to the person writing it, one visit and one customer. */
const keyOf = (writer: string | null, visit: string, customerId: string | null) => JSON.stringify([writer, visit, customerId]);

/** Throws away what was written about a customer, or on a visit without one. */
export function forgetNotes(customerId: string | null, visit?: string) {
  for (const key of drafts.keys()) {
    const [, on, about] = JSON.parse(key) as [string | null, string, string | null];
    if (about ? about === customerId : on === visit) drafts.delete(key);
  }
}

export function useNoteDraft(visit: string, customerId: string | null) {
  const key = keyOf(useStaffAccess().email, visit, customerId);
  const [draft, show] = useState(() => drafts.get(key) ?? null);
  const change = (next: NoteDraft | null) => {
    if (next) drafts.set(key, next);
    else drafts.delete(key);
    show(next);
  };
  return [draft, change] as const;
}
