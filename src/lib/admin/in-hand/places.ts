import { bedsShortText, type BedsShort } from "convex/shared/beds";
import { firstPlace, openRanges, START_STEP_MS, startsIn, teamAt, type Choosing, type OpenRange, type Person, type Team, type Therapist } from "convex/shared/places";
import { DAY_MS, resortMidnight, resortTime24 } from "convex/shared/time";

/*
 * What the calendar draws while a massage is held: the empty places cut to its length, the one that is chosen, how
 * many more fit on a day, and why a place that was tapped doesn't fit. It adds no rule of its own about what fits:
 * the days come from `openPlaces`, and the choosing is done by the functions the save uses (convex/shared/places).
 */

/** `turnaroundMs`: the end of `occupyMs`, when the room is made ready. */
export type HandPerson<Id extends string = string> = Person<Id> & { turnaroundMs: number };
export type HandDay<Id extends string = string> = {
  date: string;
  rostered: boolean;
  therapists: readonly (Therapist<Id> & { open: readonly OpenRange[] })[];
  short: readonly (BedsShort & { start: number })[];
};

/** When the guest wants to come. */
export const TIMES = {
  any: { label: "Any time", from: 0, to: 24 },
  before12: { label: "Before 12:00", from: 0, to: 12 },
  after12: { label: "After 12:00", from: 12, to: 24 },
  after15: { label: "After 15:00", from: 15, to: 24 },
  after17: { label: "After 17:00", from: 17, to: 24 },
} as const;
export type TimeWish = keyof typeof TIMES;

/** The therapist and, when somebody chose it, the start. */
export type Wanted<Id extends string = string> = { start: number; staffId?: Id };

/** One person's massage with one therapist: `end` is when it is over, `until` when the room is ready again. */
export type Piece<Id extends string = string> = { person: number; staffId: Id; start: number; end: number; until: number };
export type Place<Id extends string = string> = Team<Id> & { pieces: Piece<Id>[]; short: BedsShort | null };

const HOUR = 3_600_000;

/** Who can take whom once each person's wish for a therapist counts. */
export const withWishes = <Id extends string>(people: readonly HandPerson<Id>[], wishes: readonly (Id | undefined)[]): HandPerson<Id>[] =>
  people.map((person, i) => wishes[i] ? { ...person, can: person.can.filter((id) => id === wishes[i]) } : person);

/** The day's open starts that are still ahead, inside the time asked for and fit for these people. In time order. */
function openStarts<Id extends string>(day: HandDay<Id>, time: TimeWish, since: number): number[] {
  const midnight = resortMidnight(day.date), { from, to } = TIMES[time];
  return startsIn(day.therapists.flatMap(({ open }) => open), since)
    .filter((start) => start >= midnight + from * HOUR && (to === 24 || start < midnight + to * HOUR));
}

/** One held massage (or group) on one day: everything the screen asks about it. */
export type HandDayPlan<Id extends string = string> = {
  day: HandDay<Id>;
  people: readonly HandPerson<Id>[];
  choosing: Choosing;
  starts: readonly number[];
  open: ReadonlyMap<Id, OpenRange[]>;
};

export function planDay<Id extends string>(day: HandDay<Id>, people: readonly HandPerson<Id>[], choosing: Choosing, { time, since }: { time: TimeWish; since: number }): HandDayPlan<Id> {
  const starts = openStarts(day, time, since);
  // Worked out again, since a wish for a therapist is known only here.
  return { day, people, choosing, starts, open: openRanges(people, day.therapists, starts) };
}

/** What these therapists' time looks like with these people in it. */
export function placeFor<Id extends string>({ day, people }: Pick<HandDayPlan<Id>, "day" | "people">, team: Team<Id> | null): Place<Id> | null {
  return team && {
    ...team,
    pieces: team.staffIds.map((staffId, person) => {
      const until = team.start + people[person].occupyMs;
      return { person, staffId, start: team.start, end: until - people[person].turnaroundMs, until };
    }),
    short: day.short.find(({ start }) => start === team.start) ?? null,
  };
}

const inside = (ranges: readonly OpenRange[] | undefined, start: number) => ranges?.some(({ first, last }) => first <= start && start <= last && (start - first) % START_STEP_MS === 0) ?? false;

/** This start with this therapist as one of them, or null when it isn't open. */
export const placeAt = <Id extends string>(plan: HandDayPlan<Id>, { start, staffId }: Wanted<Id>): Place<Id> | null =>
  (staffId ? inside(plan.open.get(staffId), start) : plan.starts.includes(start))
    ? placeFor(plan, teamAt(plan.people, plan.day.therapists, start, plan.choosing, staffId)) : null;

/** The place offered first: the one the save would pick by itself. */
export const firstOf = <Id extends string>(plan: HandDayPlan<Id>): Place<Id> | null =>
  placeFor(plan, firstPlace(plan.people, plan.day.therapists, plan.starts, plan.choosing));

function closest(starts: readonly number[], to: number): number | undefined {
  let best: number | undefined;
  for (const start of starts) if (best === undefined || Math.abs(start - to) < Math.abs(best - to)) best = start;
  return best;
}

/**
 * The open place closest to what was wanted. `keep` says what matters more when both can't be had:
 * - `therapist`: somebody tapped in this column, or the booking has this therapist. Anybody else only when they have no place at all.
 * - `time`: the massage changed under a chosen time. Anybody free then, before another time.
 */
export function nearestPlace<Id extends string>(plan: HandDayPlan<Id>, wanted: Wanted<Id>, keep: "therapist" | "time"): Place<Id> | null {
  const exact = placeAt(plan, wanted);
  if (exact) return exact;
  const theirs = wanted.staffId ? closest(startsIn(plan.open.get(wanted.staffId) ?? []), wanted.start) : undefined;
  const anybodys = closest(plan.starts, wanted.start);
  if (theirs !== undefined && (keep === "therapist" || Math.abs(theirs - wanted.start) <= Math.abs(anybodys! - wanted.start))) return placeAt(plan, { start: theirs, staffId: wanted.staffId });
  return anybodys === undefined ? null : placeAt(plan, { start: anybodys });
}

/** The next start before (-1) or after (1) this place: with the same therapist for one person, else anybody. */
export function stepPlace<Id extends string>(plan: HandDayPlan<Id>, place: Team<Id>, by: 1 | -1): Place<Id> | null {
  const next = (starts: readonly number[]) => by > 0 ? starts.find((start) => start > place.start) : [...starts].reverse().find((start) => start < place.start);
  const own = plan.people.length === 1 ? place.staffIds[0] : undefined;
  const theirs = own && next(startsIn(plan.open.get(own) ?? []));
  if (theirs !== undefined) return placeAt(plan, { start: theirs, staffId: own });
  const anybodys = next(plan.starts);
  if (anybodys === undefined) return null;
  // Whoever was chosen stays chosen where they can.
  for (const staffId of place.staffIds) {
    const kept = placeAt(plan, { start: anybodys, staffId });
    if (kept) return kept;
  }
  return placeAt(plan, { start: anybodys });
}

/** How many more of these fit that day, one after the other with each therapist (for several people: one group after the other). */
export function placesLeft<Id extends string>({ people, open, starts }: HandDayPlan<Id>): number {
  const size = Math.max(...people.map(({ occupyMs }) => occupyMs));
  if (people.length === 1) {
    let count = 0;
    for (const ranges of open.values()) for (const { first, last } of ranges) count += Math.floor((last - first) / size) + 1;
    return count;
  }
  let count = 0, free = -Infinity;
  for (const start of starts) if (start >= free) {
    count++;
    free = start + size;
  }
  return count;
}

/**
 * The empty places to draw. A long free stretch is cut into as many as fit, one after the other. Where the chosen
 * start (or the place a booking has now) lies in a stretch, they are cut around it, so its own time stays one of them.
 * `held` is drawn by itself and is not in the list.
 */
export function tilesOf<Id extends string>(plan: HandDayPlan<Id>, anchors: readonly number[], held?: readonly Piece<Id>[]): Tile<Id>[] {
  const tiles: Tile<Id>[] = [];
  for (const { id } of plan.day.therapists) {
    const mine = held?.find((piece) => piece.staffId === id);
    const column: Tile<Id>[] = [];
    // For a group one free stretch can hold several ranges of starts, so a place is checked against the whole column.
    const at = (start: number): Tile<Id> | null => {
      const place = placeAt(plan, { start, staffId: id }), piece = place?.pieces.find(({ staffId }) => staffId === id);
      const clear = piece && [...column, ...(mine ? [mine] : [])].every((other) => piece.until <= other.start || other.until <= piece.start);
      return clear ? { ...piece, short: place!.short } : null;
    };
    for (const { first, last } of plan.open.get(id) ?? []) {
      // A turnaround may end between two quarter hours.
      const quarter = (time: number) => first + Math.ceil((time - first) / START_STEP_MS) * START_STEP_MS;
      const inRange = (start: number) => first <= start && start <= last && (start - first) % START_STEP_MS === 0;
      const anchor = mine && inRange(mine.start) ? mine.start : anchors.find(inRange);
      // The therapist may take a shorter or a longer massage of the group at another start, so each place is asked for.
      for (let start = anchor ?? first; start <= last; ) {
        const tile = at(start);
        if (tile) column.push(tile);
        start = tile ? quarter(tile.until) : start + START_STEP_MS;
      }
      if (anchor !== undefined) for (let start = anchor - START_STEP_MS; start >= first; start -= START_STEP_MS) {
        const tile = at(start);
        if (tile) column.push(tile);
      }
    }
    tiles.push(...column.sort((a, b) => a.start - b.start));
  }
  return tiles;
}

/** An empty place. With `last` it is a free stretch in one piece: any quarter hour up to then can be taken. */
export type Tile<Id extends string = string> = Piece<Id> & { short: BedsShort | null; last?: number };

/** For a break one start is as good as the next, so each free stretch is drawn once and the press says when. */
export const stretchesOf = <Id extends string>({ day, open, people: [{ occupyMs }] }: HandDayPlan<Id>): Tile<Id>[] =>
  day.therapists.flatMap(({ id }) => (open.get(id) ?? []).map(({ first, last }) => ({ person: 0, staffId: id, start: first, last, end: last + occupyMs, until: last + occupyMs, short: null })));

/** The start in this empty place closest to where it was pressed. */
export const startIn = ({ start, last = start }: Pick<Tile, "start" | "last">, at: number) => Math.min(last, Math.max(start, start + Math.floor((at - start) / START_STEP_MS) * START_STEP_MS));

/** The empty places of each day by itself, each cut once, when a week asks for them. */
export function tilesByDay<Id extends string>(plans: ReadonlyMap<string, HandDayPlan<Id>>, stretches = false) {
  const cut = new Map<string, Tile<Id>[]>();
  return (date: string) => {
    const plan = plans.get(date), known = cut.get(date) ?? (plan ? stretches ? stretchesOf(plan) : tilesOf(plan, []) : []);
    if (plan) cut.set(date, known);
    return known;
  };
}

/** What is on the calendar in a therapist's column, for the sentence about a place that doesn't fit. */
export type Taken = { staffId: string; from: number; to: number; what: "booking" | "turnaround" | "break" | "time_off"; name: string };
export type WhyFacts = {
  taken: readonly Taken[];
  shifts: readonly { staffId: string; start: number; end: number }[];
  /** "Thai massage", when all of them have the same one. */
  service?: string;
  /** The therapist this is for, by name. */
  only?: string;
  now: number;
  time: TimeWish;
};

const minutes = (ms: number) => {
  const all = Math.round(ms / 60_000), hours = Math.floor(all / 60), rest = all % 60;
  return [hours && `${hours} h`, rest && `${rest} min`].filter(Boolean).join(" ") || "0 min";
};

const shiftsOf = ({ day }: Pick<HandDayPlan, "day">, staffId: string, shifts: WhyFacts["shifts"]) => {
  const midnight = resortMidnight(day.date);
  return shifts.filter((shift) => shift.staffId === staffId && shift.end > midnight && shift.start < midnight + DAY_MS).sort((a, b) => a.start - b.start);
};

/** Why this therapist takes none of them all day, or null when they could at some time. */
export function whyNever<Id extends string>(plan: HandDayPlan<Id>, staffId: Id, name: string, { shifts, service, only, now }: Pick<WhyFacts, "shifts" | "service" | "only" | "now">): string | null {
  const midnight = resortMidnight(plan.day.date), today = now >= midnight && now < midnight + DAY_MS;
  if (!shiftsOf(plan, staffId, shifts).length) return `${name} is off ${today ? "today" : "that day"}.`;
  if (plan.people.some(({ can }) => can.includes(staffId))) return null;
  return only && only !== name ? `This is for ${only} only.` : `${name} doesn’t do ${service ?? "this"}.`;
}

/** Why these can't start here: the one reason somebody would say, never empty. */
export function whyNot<Id extends string>(plan: HandDayPlan<Id>, { start, staffId }: { start: number; staffId: Id }, name: string, facts: WhyFacts): string {
  const never = whyNever(plan, staffId, name, facts);
  if (never) return never;
  const { taken, shifts, now, time } = facts, { day, people } = plan, midnight = resortMidnight(day.date);
  const theirs = shiftsOf(plan, staffId, shifts), lengths = people.filter(({ can }) => can.includes(staffId)).map(({ occupyMs }) => occupyMs);
  if (start < now) return "That time has passed.";
  const here = taken.filter((one) => one.staffId === staffId).sort((a, b) => a.from - b.from);
  const said = (one: Taken) => one.what === "booking" ? `${name} has ${one.name} ${resortTime24(one.from)} to ${resortTime24(one.to)}.`
    : one.what === "turnaround" ? `${name} gets the room ready until ${resortTime24(one.to)}.`
      : one.what === "break" ? `${name} is on a break ${resortTime24(one.from)} to ${resortTime24(one.to)}.`
        : `${name} is away ${resortTime24(one.from)} to ${resortTime24(one.to)}.`;
  const on = here.find((one) => one.from <= start && start < one.to);
  if (on) return said(on);
  const shift = theirs.find((one) => one.start <= start && start < one.end);
  if (!shift) {
    const next = theirs.find((one) => one.start > start);
    return next ? `${name} starts at ${resortTime24(next.start)}.` : `${name} finishes at ${resortTime24(theirs[theirs.length - 1].end)}.`;
  }
  const size = Math.min(...lengths), blocked = here.find((one) => one.from > start && one.from < start + size);
  if (blocked) return blocked.what === "turnaround" ? said(blocked) : `Only ${minutes(blocked.from - start)} free with ${name} here.`;
  if (start + size > shift.end) return `${name} finishes at ${resortTime24(shift.end)}.`;
  const { from, to } = TIMES[time];
  if (start < midnight + from * HOUR || to < 24 && start >= midnight + to * HOUR) return "Outside the time the guest asked for.";
  const short = day.short.find((one) => one.start === start);
  if (short && !plan.starts.includes(start)) return bedsShortText(short);
  return people.length > 1 ? `Not enough people are free at ${resortTime24(start)}.` : `${name} can’t take this at ${resortTime24(start)}.`;
}
