import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { addDays, nightsBetween, stayDates } from "convex/shared/dates";
import { capacityFor } from "convex/shared/guestCapacity";
import { calculateDirectQuote } from "convex/shared/pricing";
import type { RangedPrice } from "convex/shared/rangedPrice";
import { calculateStayRange } from "convex/shared/stayRange";
import { formatMoney } from "@/shared/format";
import { formatDate } from "@/shared/format/dates";
import { nightsText } from "./nights";

/*
 * What the hotel calendar draws while a stay is held: the empty places cut to its nights, the one that is chosen, and
 * why a night that was tapped doesn't fit. It adds no rule of its own about which nights are free: they come from
 * `openStays`, which reads them as the save does. Days are resort days, "2026-11-12"; a stay is [from, to).
 */

type VillaId = Id<"properties">;
export type HandVilla = {
  _id: VillaId; name: string; slug: string; status: string;
  pricePerNight: number; directDiscountPercent: number; currency: string; rangedPrice?: RangedPrice;
  maxGuests: number; deskExtraGuests?: number;
};
/** `taken` null: too much stands there to check. `asks`: stays somebody wrote down that keep no nights. */
export type OpenVilla = FunctionReturnType<typeof api.bookings.calendar.openStays.openStays>[number];

/** Nights in one villa. `asks`: whose unconfirmed stay stands there; it can be booked, after a word with them. */
export type StayPlace = { villaId: VillaId; from: string; to: string; asks: string | null };
/** Free nights in a row that are too few. */
export type ShortGap = { villaId: VillaId; from: string; to: string; nights: number };
export type WantedStay = { from: string; villaId?: VillaId };

type Run = { from: string; to: string };
type VillaRuns = {
  villa: HandVilla;
  /** Why the villa has no place at all: too few beds, another villa was asked for, or too much to check. */
  never: "small" | "other" | "unknown" | null;
  runs: readonly Run[];
  asks: OpenVilla["asks"];
};
export type VillaPlan = {
  nights: number; guests: number;
  /** Nights that were read, and the first day somebody can arrive. */
  from: string; to: string; since: string;
  /** Only arrivals on this day. */
  arrival: string | undefined;
  wish: VillaId | undefined;
  villas: readonly VillaRuns[];
};

export type StayAsked = {
  villas: readonly HandVilla[]; open: readonly OpenVilla[];
  from: string; to: string; since: string;
  nights: number; guests: number;
  /** The one villa they asked for. */
  wish?: VillaId; arrival?: string;
};

export function planVillas({ villas, open, from, to, since, nights, guests, wish, arrival }: StayAsked): VillaPlan {
  const first = since > from ? since : from, days = first < to ? stayDates(first, to) : [], rows = new Map(open.map((one) => [one.propertyId, one]));
  return {
    nights, guests, from, to, since, arrival, wish,
    villas: villas.flatMap((villa) => {
      // A villa nobody can book isn't in the answer.
      const row = rows.get(villa._id);
      if (!row) return [];
      const taken = new Set(row.taken ?? days), runs: Run[] = [];
      for (const day of days) {
        const last = runs[runs.length - 1];
        if (taken.has(day)) continue;
        if (last?.to === day) last.to = addDays(day);
        else runs.push({ from: day, to: addDays(day) });
      }
      const never = capacityFor(villa, { staff: true }) < guests ? "small" : wish && wish !== villa._id ? "other" : row.taken === null ? "unknown" : null;
      return [{ villa, never, runs, asks: row.asks }];
    }),
  };
}

const rowOf = (plan: VillaPlan, villaId: string | undefined) => plan.villas.find(({ villa }) => villa._id === villaId);
/** Whether the stay can arrive on this day inside these free nights. */
const opens = ({ nights, arrival }: VillaPlan, run: Run, day: string) => (arrival === undefined || arrival === day) && run.from <= day && addDays(day, nights) <= run.to;
const asksIn = ({ asks }: VillaRuns, from: string, to: string) => asks.find((one) => one.from < to && from < one.to)?.name.trim() ?? null;
const place = (row: VillaRuns, from: string, nights: number): StayPlace => ({ villaId: row.villa._id, from, to: addDays(from, nights), asks: asksIn(row, from, addDays(from, nights)) });

/** This villa from this day, or null when it isn't free for all nights. */
export function stayAt(plan: VillaPlan, villaId: string, day: string): StayPlace | null {
  const row = rowOf(plan, villaId);
  return row && !row.never && row.runs.some((run) => opens(plan, run, day)) ? place(row, day, plan.nights) : null;
}

/** Every day the stay can arrive in this villa, in order. */
function arrivals(plan: VillaPlan, { never, runs }: VillaRuns): string[] {
  if (never) return [];
  return runs.flatMap((run) => {
    const last = addDays(run.to, -plan.nights);
    if (last < run.from) return [];
    return plan.arrival !== undefined ? opens(plan, run, plan.arrival) ? [plan.arrival] : [] : stayDates(run.from, addDays(last));
  });
}

/** What the stay costs there: `to` is more than `from` where the last price is set later. */
export function stayPrice(villa: HandVilla, nights: number): { from: number; to: number; currency: string } {
  if (!villa.rangedPrice) {
    const { directTotal } = calculateDirectQuote(villa, nights);
    return { from: directTotal, to: directTotal, currency: villa.currency };
  }
  const { minimumTotal, maximumTotal } = calculateStayRange(villa.rangedPrice, villa, nights);
  return { from: minimumTotal, to: maximumTotal, currency: villa.currency };
}
export const priceWords = ({ from, to, currency }: { from: number; to: number; currency: string }) => from === to ? formatMoney(from, currency) : `${formatMoney(from, currency)}–${formatMoney(to, currency)}`;

/** Of places that begin on the same day: one nobody has to be asked about, then the cheapest, then the calendar's own order. */
function best(plan: VillaPlan, places: readonly StayPlace[]): StayPlace | null {
  const cost = (one: StayPlace) => stayPrice(rowOf(plan, one.villaId)!.villa, plan.nights).from;
  return places.reduce<StayPlace | null>((kept, one) => {
    if (!kept) return one;
    const word = Number(one.asks !== null) - Number(kept.asks !== null);
    return word < 0 || word === 0 && cost(one) < cost(kept) ? one : kept;
  }, null);
}
const anywhere = (plan: VillaPlan, day: string) => best(plan, plan.villas.flatMap(({ villa }) => stayAt(plan, villa._id, day) ?? []));

/** The place offered first: the soonest from this day on. */
export function firstStay(plan: VillaPlan, from: string): StayPlace | null {
  const soonest = plan.villas.flatMap((row) => arrivals(plan, row).find((day) => day >= from) ?? []).sort()[0];
  return soonest === undefined ? null : anywhere(plan, soonest);
}

const apart = (a: string, b: string) => Math.abs(nightsBetween(a, b));
/** The day closest to `to`; the earlier of two that are as close. */
const closest = (days: readonly string[], to: string) => days.reduce<string | undefined>((kept, day) => kept === undefined || apart(day, to) < apart(kept, to) ? day : kept, undefined);

/**
 * The free place closest to what was wanted.
 * - `villa`: somebody tapped a night in this villa. A place with that night in it comes first, and another villa only when this one has no place at all.
 * - `days`: the nights or the guests changed under a chosen arrival. Any villa free from that day, before another day.
 */
export function nearestStay(plan: VillaPlan, { from, villaId }: WantedStay, keep: "villa" | "days"): StayPlace | null {
  const row = rowOf(plan, villaId), exact = villaId && stayAt(plan, villaId, from);
  if (exact) return exact;
  const theirs = row ? arrivals(plan, row) : [];
  if (keep === "villa" && row && theirs.length) {
    const around = theirs.filter((day) => day <= from && from < addDays(day, plan.nights));
    return place(row, closest(around.length ? around : theirs, from)!, plan.nights);
  }
  const same = anywhere(plan, from);
  if (same) return same;
  const day = closest([...new Set(plan.villas.flatMap((one) => arrivals(plan, one)))].sort(), from), own = closest(theirs, from);
  if (day === undefined) return null;
  return row && own !== undefined && apart(own, from) <= apart(day, from) ? place(row, own, plan.nights) : anywhere(plan, day);
}

/** The next place before (-1) or after (1) this one: a day on in the same villa, else in any; on a fixed day the next villa. */
export function stepStay(plan: VillaPlan, { villaId, from }: Pick<StayPlace, "villaId" | "from">, by: 1 | -1): StayPlace | null {
  if (plan.arrival !== undefined) {
    const free = plan.villas.flatMap(({ villa }) => stayAt(plan, villa._id, plan.arrival!) ?? []), at = free.findIndex((one) => one.villaId === villaId);
    return free[at + by] ?? null;
  }
  const next = (days: readonly string[]) => by > 0 ? days.find((day) => day > from) : days.findLast((day) => day < from);
  const row = rowOf(plan, villaId), own = row && next(arrivals(plan, row));
  if (row && own !== undefined) return place(row, own, plan.nights);
  const day = next([...new Set(plan.villas.flatMap((one) => arrivals(plan, one)))].sort());
  return day === undefined ? null : anywhere(plan, day);
}

/** The days closest to a full one that have a place, each with its best villa; the closest first. */
export function nearestDays(plan: VillaPlan, day: string, count = 3): StayPlace[] {
  const any = { ...plan, arrival: undefined };
  return [...new Set(any.villas.flatMap((row) => arrivals(any, row)))].sort((a, b) => apart(a, day) - apart(b, day) || a.localeCompare(b)).slice(0, count).flatMap((one) => anywhere(any, one) ?? []);
}

/**
 * The empty places to draw, and the gaps that are too short. A long row of free nights is cut into as many as fit, from
 * the first day on screen; where the chosen place lies in it, around that one (which is drawn by itself). `own`: where a
 * stay that moves is now; it stays one of the empty places.
 */
export function stayTiles(plan: VillaPlan, { held, own, shownFrom }: { held?: StayPlace | null; own?: { villaId: string; from: string } | null; shownFrom: string }): { tiles: StayPlace[]; short: ShortGap[] } {
  const tiles: StayPlace[] = [], short: ShortGap[] = [];
  for (const row of plan.villas) {
    if (row.never) continue;
    const villaId = row.villa._id;
    for (const run of row.runs) {
      const free = nightsBetween(run.from, run.to);
      if (free < plan.nights) {
        // Nights past the end of what was read may be free as well.
        if (run.to < plan.to) short.push({ villaId, ...run, nights: free });
        continue;
      }
      if (plan.arrival !== undefined) {
        if (opens(plan, run, plan.arrival) && !(held?.villaId === villaId && held.from === plan.arrival)) tiles.push(place(row, plan.arrival, plan.nights));
        continue;
      }
      const anchor = [held, own].find((one) => one?.villaId === villaId && opens(plan, run, one.from))?.from ?? (opens(plan, run, shownFrom) ? shownFrom : run.from);
      const starts: string[] = [];
      for (let day = anchor; opens(plan, run, day); day = addDays(day, plan.nights)) starts.push(day);
      for (let day = addDays(anchor, -plan.nights); opens(plan, run, day); day = addDays(day, -plan.nights)) starts.unshift(day);
      tiles.push(...starts.filter((day) => !(held?.villaId === villaId && held.from === day)).map((day) => place(row, day, plan.nights)));
    }
  }
  return { tiles, short };
}

export { furtherToAsk, MOST_ASKED, MOST_NIGHTS, nightsText, nightsToAsk } from "./nights";
/** What is on the calendar, for the sentence about a night that doesn't fit. `who` null: nobody, the nights are blocked. */
export type Standing = { villaId: string; from: string; to: string; who: string | null; why?: string };

export const dayWords = (day: string) => formatDate(day, { style: "short" });
/** "12 to 15 Nov", "30 Jan to 2 Feb": arrival to departure. */
export const datesWords = ({ from, to }: { from: string; to: string }) => `${from.slice(0, 7) === to.slice(0, 7) ? Number(from.slice(8)) : dayWords(from)} to ${dayWords(to)}`;

/** Why the stay can't have this night in this villa: the one reason somebody would say, never empty. */
export function whyNotStay(plan: VillaPlan, villaId: string, day: string, standing: readonly Standing[]): string {
  const row = rowOf(plan, villaId);
  if (!row) return "This villa can’t be booked.";
  const { name } = row.villa;
  if (row.never === "small") return `${name} sleeps ${capacityFor(row.villa, { staff: true })}, and this is for ${plan.guests}.`;
  if (row.never === "other") return `This is for ${rowOf(plan, plan.wish)?.villa.name ?? "another villa"} only.`;
  if (row.never === "unknown") return `Too much is booked in ${name} to check. Look at fewer days.`;
  if (day < plan.since) return "That night has passed.";
  const here = standing.filter((one) => one.villaId === villaId).sort((a, b) => a.from.localeCompare(b.from));
  const said = (one: Standing) => one.who === null ? `${name} is blocked ${datesWords(one)}${one.why ? `: ${one.why}` : ""}.` : `${one.who} has ${name} ${datesWords(one)}.`;
  const run = row.runs.find((one) => one.from <= day && day < one.to);
  if (!run) {
    const on = here.find((one) => one.from <= day && day < one.to);
    return on ? said(on) : `${name} is taken that night.`;
  }
  const free = nightsBetween(run.from, run.to), next = here.find((one) => one.from >= run.to);
  if (free < plan.nights) return `Only ${nightsText(free)} free in ${name} here${next?.from === run.to ? `. ${said(next)}` : "."}`;
  if (plan.arrival !== undefined) return `This is for ${dayWords(plan.arrival)}.`;
  // Free from here, though not for all nights.
  return next?.from === run.to ? said(next) : `${name} isn’t free for ${nightsText(plan.nights)} from ${dayWords(day)}.`;
}
