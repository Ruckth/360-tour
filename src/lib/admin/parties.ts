import { normalizeGuestPhone } from "convex/shared/phone";

/*
 * Bookings under one phone number on overlapping days read as one party on the calendar. Worked out from what
 * this person was sent, so a hidden number joins nothing. It is never stored and never used for money.
 */

export type PartyEntry = {
  id: string;
  /** Absent or empty: joins nothing. */
  phone?: string;
  /** The days it covers: `from` included, `to` not (`yyyy-MM-dd`). */
  from: string;
  to: string;
  /** Breaks ties between entries of the same day: earlier first. */
  order: number;
};
export type Party = { index: number; size: number; color: string; ids: string[] };

/** Mid tones that read as a spine on light and dark bars; "1 of 3" says it without them. */
const COLORS = ["#7c3aed", "#0f766e", "#c2410c", "#be185d", "#1d4ed8"];

/** A number worth matching on: at least 8 digits, and not one digit repeated (a placeholder). */
function phoneKey(phone = "") {
  const digits = (normalizeGuestPhone(phone) ?? phone).replace(/\D/g, "");
  return digits.length >= 8 && !/^(\d)\1+$/.test(digits.slice(-8)) ? digits : "";
}

export function partiesOf(entries: readonly PartyEntry[]): Map<string, Party> {
  const byPhone = new Map<string, PartyEntry[]>();
  for (const entry of [...entries].sort((a, b) => a.from.localeCompare(b.from) || a.order - b.order)) {
    const key = phoneKey(entry.phone);
    if (key) byPhone.set(key, [...(byPhone.get(key) ?? []), entry]);
  }
  const parties = new Map<string, Party>();
  let found = 0;
  const add = (members: PartyEntry[]) => {
    if (members.length < 2) return;
    const color = COLORS[found++ % COLORS.length], ids = members.map((member) => member.id);
    ids.forEach((id, index) => parties.set(id, { index: index + 1, size: ids.length, color, ids }));
  };
  for (const group of byPhone.values()) {
    let members: PartyEntry[] = [], until = "";
    for (const entry of group) {
      if (members.length && entry.from >= until) {
        add(members);
        members = [];
      }
      members.push(entry);
      if (entry.to > until) until = entry.to;
    }
    add(members);
  }
  return parties;
}
