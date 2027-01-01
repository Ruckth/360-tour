/*
 * Bookings under one phone number on overlapping days read as one party on the calendar, and so do people who
 * were booked together (the same mark and the same start). Worked out from what this person was sent, so a
 * hidden number joins nothing. It is never used for money.
 */

export type PartyEntry = {
  id: string;
  /** Absent or empty: joins nothing. */
  phone?: string;
  /** The days it covers: `from` included, `to` not (`yyyy-MM-dd`). */
  from: string;
  to: string;
  /** Breaks ties between entries of the same day: earlier first. A massage's start. */
  order: number;
  /** People booked together carry the same one (`appointments.togetherId`). It counts for those with the same start. */
  mark?: string;
};
/** `samePhone`: a phone number is what ties some of them. */
export type Party = { index: number; size: number; color: string; ids: string[]; samePhone: boolean };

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
  for (const entry of [...entries].sort(inOrder)) {
    const key = phoneKey(entry.phone, rules);
    if (key) byPhone.set(key, [...(byPhone.get(key) ?? []), entry]);
  }
  const groups: { members: PartyEntry[]; samePhone: boolean }[] = [];
  const add = (members: PartyEntry[]) => { if (members.length > 1) groups.push({ members, samePhone: true }); };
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
  const byMark = new Map<string, PartyEntry[]>(), given = new Map(entries.map((entry, i) => [entry.id, i]));
  for (const entry of entries) if (entry.mark) byMark.set(markKey(entry), [...(byMark.get(markKey(entry)) ?? []), entry]);
  for (const members of byMark.values()) {
    if (members.length < 2) continue;
    const touched = groups.filter((group) => group.members.some((member) => members.some(({ id }) => id === member.id)));
    const all = new Map([...touched.flatMap((group) => group.members), ...members].map((member) => [member.id, member]));
    for (const group of touched) groups.splice(groups.indexOf(group), 1);
    groups.push({ members: [...all.values()].sort((a, b) => inOrder(a, b) || given.get(a.id)! - given.get(b.id)!), samePhone: touched.length > 0 });
  }
  const parties = new Map<string, Party>();
  groups.forEach(({ members, samePhone }, i) => {
    const ids = members.map((member) => member.id);
    ids.forEach((id, index) => parties.set(id, { index: index + 1, size: ids.length, color: COLORS[i % COLORS.length], ids, samePhone }));
  });
  return parties;
}

const inOrder = (a: PartyEntry, b: PartyEntry) => a.from.localeCompare(b.from) || a.order - b.order;
const markKey = ({ mark, order }: PartyEntry) => `${mark}@${order}`;

/**
 * Who came with this one, without it: the one answer for Move, "Only Maya", Cancel and Add person. The same start
 * and the same mark; without a mark, the same phone number. Somebody without one goes with the first marked
 * group under their number, so two pairs under one number stay two pairs.
 */
export function cameTogether(id: string, entries: readonly PartyEntry[], parties: ReadonlyMap<string, Party>): string[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry])), me = byId.get(id);
  const sameStart = (parties.get(id)?.ids ?? []).flatMap((other) => { const entry = byId.get(other); return entry && me && entry.order === me.order ? [entry] : []; });
  const first = sameStart.find((entry) => entry.mark)?.mark;
  return sameStart.filter((entry) => entry.id !== id && (entry.mark ?? first) === (me!.mark ?? first)).map((entry) => entry.id);
}
