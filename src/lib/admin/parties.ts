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

/** The phone rules of every country (`normalizeGuestPhone`): 25 KB, so a page asks for them only for `oddPhone`s. */
export type PhoneRules = (phone: string) => string | undefined;

/** `+`, the country code, then the number without the zero some people keep before it ("+44 (0)20…"). */
const INTERNATIONAL = /^\+(?:1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|2[1-689]\d|3[578]\d|42\d|50\d|59\d|6[789]\d|8[03578]\d|9[679]\d)[1-9]\d{4,12}$/;

/** Numbers as the booking forms save them ("+66812345678") and as Thais type them, read as `PhoneRules` read them. */
function plainPhone(phone: string): string | undefined {
  const compact = phone.trim().replace(/[ -]/g, "");
  if (/^0[689]\d{8}$/.test(compact)) return `+66${compact.slice(1)}`;
  return INTERNATIONAL.test(compact) ? compact : undefined;
}

/** Written some other way ("0066 81…", "+66 (0)81…"): only the full rules tell whose number it is. */
export const oddPhone = (phone: string | undefined) => (phone?.replace(/\D/g, "").length ?? 0) >= 8 && !plainPhone(phone!);

/** A number worth matching on: at least 8 digits, and not one digit repeated (a placeholder). */
function phoneKey(phone = "", rules?: PhoneRules) {
  const digits = (plainPhone(phone) ?? rules?.(phone) ?? phone).replace(/\D/g, "");
  return digits.length >= 8 && !/^(\d)\1+$/.test(digits.slice(-8)) ? digits : "";
}

/** Without `rules`, an `oddPhone` only joins a number written the same way. */
export function partiesOf(entries: readonly PartyEntry[], rules?: PhoneRules): Map<string, Party> {
  const byPhone = new Map<string, PartyEntry[]>();
  for (const entry of [...entries].sort((a, b) => a.from.localeCompare(b.from) || a.order - b.order)) {
    const key = phoneKey(entry.phone, rules);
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
