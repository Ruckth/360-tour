import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionArgs } from "convex/server";
import { addDaysIso } from "convex/shared/dates";
import { resortMidnight, resortTime24, resortTodayIso } from "convex/shared/time";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { firstName } from "@/lib/admin/in-hand/calendar";
import { and } from "@/lib/admin/in-hand/hold";
import { firstOf, nearestPlace, placeAt, placesLeft, planDay, startIn, stepPlace, tilesByDay, tilesOf, whyNever, whyNot, withWishes, type Place, type Taken, type TimeWish, type Wanted } from "@/lib/admin/in-hand/places";
import type { ScheduleData } from "@/lib/schedule-changes";
import { weekDays, weekFrom } from "@/lib/admin/in-hand/week";
import { formatDate } from "@/shared/format/dates";
import { focusMain } from "./Choice";
import type { HandPiece, HandSceneStore, HandTile } from "./scene";
import { useQuarterHour, useStill } from "./use-still";

type StaffId = Id<"staff">;
type HandPlace = Place<StaffId>;
/** Where somebody pointed, and what matters more if it is taken. */
export type Chosen = Wanted<StaffId> & { keep: "therapist" | "time" };
/** `from` to `to`: what was read. While another day is on its way it is still the one before. */
export type HandSchedule = Pick<ScheduleData, "appointments" | "blocks" | "shifts"> & { from: number; to: number };

const same = (a: { start: number; staffIds: readonly string[] } | null | undefined, b: { start: number; staffIds: readonly string[] } | null | undefined) =>
  a?.start === b?.start && (a?.staffIds.join() ?? "") === (b?.staffIds.join() ?? "");

/**
 * Where what is in the hand fits, and which place is chosen: for a new booking and for one that moves. It asks the
 * server, follows what others book meanwhile, and gives the calendar what to draw (scene.ts).
 */
export function usePlaces({ people, turnarounds, wishes, massage, titles, own, first, stretches = false, date, onDate, schedule, store, saving, nameOf, onChoose }: {
  /** What `openPlaces` is asked, one for each person. */
  people: FunctionArgs<typeof api.services.places.openPlaces>["people"];
  /** The end of each person's time, when the room is made ready. In minutes. */
  turnarounds: readonly number[];
  /** The therapist each of them asked for. */
  wishes: readonly (StaffId | undefined)[];
  /** "Thai massage", when all of them have the same. */
  massage: string | undefined;
  titles: readonly Pick<HandPiece, "title" | "what">[];
  /** Where a booking that moves is now. */
  own?: Omit<HandPlace, "short">;
  first: Chosen | null;
  /** A break: free stretches are drawn whole, and a day counts who has one. */
  stretches?: boolean;
  /** The calendar's day. */
  date: string;
  onDate: (date: string) => void;
  schedule: HandSchedule;
  store: HandSceneStore;
  saving: boolean;
  nameOf: (id: string) => string;
  onChoose: () => void;
}) {
  const now = useStill(useQuarterHour()), today = resortTodayIso(now);
  const [chosen, setChosen] = useState(first);
  const [time, setTime] = useState<TimeWish>("any");
  const [note, setNote] = useState("");

  // The open day first and the rest of the week after it, so the first places wait for one day only. Another day of
  // the same week asks nothing.
  const day = date < today ? today : date;
  const [week, setWeek] = useState(() => ({ from: weekFrom(day, today), first: day }));
  if (day < week.from || day > addDaysIso(week.from, 6)) setWeek({ from: weekFrom(day, today), first: day });
  const dates = useMemo(() => weekDays(week.from), [week.from]);
  // The question by its content, so typing a name asks nothing again.
  const question = JSON.stringify(people), asked = useMemo(() => JSON.parse(question) as typeof people, [question]);
  const firstDay = useQuery(api.services.places.openPlaces, { people: asked, dates: [week.first] });
  const otherDays = useQuery(api.services.places.openPlaces, firstDay && !firstDay.problem ? { people: asked, dates: dates.filter((one) => one !== week.first && one >= today) } : "skip");
  const live = useMemo(() => ({ question, firstDay, otherDays, schedule }), [question, firstDay, otherDays, schedule]);
  // An answer to another question than the one on screen says nothing about it.
  const seen = useStill(live), answer = seen.question === question ? seen.firstDay : undefined;

  const wish = wishes.join(), rest = turnarounds.join();
  const plans = useMemo(() => {
    const choosing = answer?.choosing;
    if (!answer || !choosing) return new Map<string, ReturnType<typeof planDay<StaffId>>>();
    const after = rest.split(","), theirs = wish.split(",").map((id) => id ? id as StaffId : undefined);
    const them = withWishes(answer.people.map((person, i) => ({ ...person, turnaroundMs: Number(after[i] ?? 0) * 60_000 })), theirs);
    return new Map([...answer.days, ...(seen.otherDays?.days ?? [])].map((one) => [one.date, planDay<StaffId>(one, them, choosing, { time, since: now })]));
  }, [answer, seen.otherDays, rest, wish, time, now]);
  const plan = plans.get(day);

  // A chosen time goes along to another day, with the same therapist when they are free then.
  const wanted = useMemo(() => chosen && { ...chosen, start: resortMidnight(day) + chosen.start - resortMidnight(resortTodayIso(chosen.start)) }, [chosen, day]);
  const stays = own !== undefined && time === "any" && wanted?.start === own.start && own.staffIds.some((id) => id === wanted.staffId);
  const place = useMemo((): HandPlace | null => {
    if (!plan) return null;
    // Where it is now is no question, also when it couldn't be booked there today.
    if (stays) return { ...own, short: null };
    return wanted ? nearestPlace(plan, wanted, wanted.keep) : firstOf(plan);
  }, [plan, wanted, stays, own]);
  const words = useCallback((one: Pick<HandPlace, "start" | "staffIds">) => `${resortTime24(one.start)} with ${and(one.staffIds.map(nameOf))}`, [nameOf]);

  // Says so when the place changed without this person's doing, or when it no longer suits what they chose.
  const ask = JSON.stringify([question, wish, time, day]);
  const [last, setLast] = useState<{ ask: string; chosen: Chosen | null; place: HandPlace | null } | null>(null);
  if (plan && (!last || last.ask !== ask || last.chosen !== chosen || !same(last.place, place))) {
    const byOthers = last?.ask === ask && last.chosen === chosen ? last.place : null;
    let kept = chosen;
    if (byOthers) {
      setNote(`${words(byOthers)} ${byOthers.start < now ? "has passed" : "was just taken"}.${place ? ` Now ${words(place)}.` : ""}`);
      // It stays where it is now, also when the first place opens up again.
      if (chosen && place) setChosen(kept = { start: place.start, staffId: place.staffIds.find((id) => id === chosen.staffId) ?? place.staffIds[0], keep: "therapist" });
    } else if (last?.ask !== ask) setNote(wanted && place && place.start !== wanted.start ? `${resortTime24(wanted.start)} doesn’t fit. Nearest: ${words(place)}.` : "");
    setLast({ ask, chosen: kept, place });
  }

  const waiting = !plan || saving;
  const taken = useMemo(() => takenBy(seen.schedule), [seen.schedule]);

  const choose = useCallback((next: Pick<HandPlace, "start" | "staffIds">, staffId?: StaffId) => {
    setChosen({ start: next.start, staffId: staffId ?? next.staffIds[0], keep: "therapist" });
    onChoose();
  }, [onChoose]);
  const goTo = useCallback((next: string) => {
    if (next < today) return;
    setChosen((before) => before && { ...before, keep: "therapist" });
    onDate(next);
  }, [onDate, today]);
  const take = useCallback((tile: { start: number; staffId: StaffId }, keyboard: boolean) => {
    if (waiting) return;
    setNote("");
    choose({ start: tile.start, staffIds: [tile.staffId] }, tile.staffId);
    // The place is gone from the calendar once it is held, so Enter goes on with the button.
    if (keyboard) requestAnimationFrame(focusMain);
  }, [choose, waiting]);
  const wished = people.length === 1 ? wishes[0] : undefined;
  const tap = useCallback((staffId: StaffId, at: number) => {
    if (waiting || !plan) return;
    const exact = placeAt(plan, { start: at, staffId });
    if (exact) {
      setNote("");
      choose(exact, staffId);
      return;
    }
    if (!reads(seen.schedule, day)) {
      setNote(stillLooking(day));
      return;
    }
    const why = whyNot(plan, { start: at, staffId }, nameOf(staffId), { taken, shifts: seen.schedule.shifts, service: massage, only: wished && nameOf(wished), now, time });
    const theirs = plan.open.get(staffId)?.length ? nearestPlace(plan, { start: at, staffId }, "therapist") : null;
    setNote(theirs ? `${why} Nearest: ${resortTime24(theirs.start)}.` : why);
    if (theirs) choose(theirs, staffId);
  }, [choose, day, massage, nameOf, now, wished, plan, seen.schedule, taken, time, waiting]);

  // What the calendar draws. While a new answer is on its way the old places stay, but can't be pressed.
  const drawn = useMemo(() => plan ? {
    // Its old place stays one of the empty ones, as it was.
    tiles: tilesOf(plan, [place?.start, own?.start].filter((start) => start !== undefined), place?.pieces),
    held: (place?.pieces ?? []).map((piece) => ({ ...piece, ...titles[piece.person], stays: same(place, own) })),
  } : null, [own, place, plan, titles]);
  // The other days, worked out when the week shows them.
  const others = useMemo(() => tilesByDay(plans, stretches), [plans, stretches]);
  const tilesOn = useCallback((one: string) => one === day && !stretches ? drawn?.tiles ?? [] : others(one), [day, drawn, others, stretches]);
  const tapDay = useCallback((staffId: StaffId, one: string, time: number | null) => {
    const plan = plans.get(one);
    if (waiting) return;
    if (!plan || !reads(seen.schedule, one)) {
      setNote(stillLooking(one));
      return;
    }
    const held = one === day ? place?.pieces.find((piece) => piece.staffId === staffId) : undefined;
    // Without a point on the screen: the closest to the time in the hand.
    const at = time ?? resortMidnight(one) + (place ? place.start - resortMidnight(day) : 0);
    const away = ({ start, until }: { start: number; until: number }) => Math.max(0, start - at, at - until);
    const near = tilesOn(one).filter((tile) => tile.staffId === staffId).reduce<HandTile | null>((best, tile) => best && away(best) <= away(tile) ? best : tile, null);
    if (held && (!near || away(held) <= away(near))) return;
    if (!near) {
      const name = nameOf(staffId), never = whyNever(plan, staffId, name, { shifts: seen.schedule.shifts, service: massage, only: wished && nameOf(wished), now });
      setNote(never ?? `No place with ${name} ${one === today ? "today" : `on ${formatDate(one, { style: "short", weekday: true })}`}.`);
      return;
    }
    setNote("");
    choose({ start: startIn(near, at), staffIds: [staffId] }, staffId);
    if (one !== day) onDate(one);
    if (time === null) requestAnimationFrame(focusMain);
  }, [choose, day, massage, nameOf, now, onDate, place, plans, seen.schedule, tilesOn, today, waiting, wished]);
  const shortest = plan ? Math.min(...plan.people.map((person) => person.occupyMs)) / 60_000 : 60;
  const shown = useRef<{ day: string; week: string; drawn: NonNullable<typeof drawn>; tilesOn: typeof tilesOn } | null>(null);
  const moveWeek = useCallback((by: 1 | -1) => {
    const next = addDaysIso(week.from, 7 * by);
    goTo(by < 0 && addDaysIso(day, -7) < today ? today : next < today ? today : addDaysIso(day, 7 * by));
  }, [day, goTo, today, week.from]);
  const dayCounts = useMemo(() => dates.map((one) => {
    const known = plans.get(one);
    return { date: one, left: one < today ? 0 : !known ? null : stretches ? [...known.open.values()].filter((ranges) => ranges.length).length : placesLeft(known), closed: known ? !known.day.rostered : false };
  }), [dates, plans, stretches, today]);
  useLayoutEffect(() => {
    if (drawn) shown.current = { day, week: week.from, drawn, tilesOn };
    const { tiles, held } = shown.current?.day === day ? shown.current.drawn : { tiles: [], held: [] };
    store.set({ date: day, waiting, tiles, held, dates: dayCounts, shortest, take, tap, tilesOn: shown.current?.week === week.from ? shown.current.tilesOn : tilesOn, tapDay, go: goTo, week: moveWeek });
  }, [day, dayCounts, drawn, goTo, moveWeek, shortest, store, take, tap, tapDay, tilesOn, waiting, week.from]);
  useLayoutEffect(() => () => store.set(null), [store]);
  // A day that is over has no empty places: the calendar goes to today.
  useEffect(() => { if (date !== day) onDate(day); }, [date, day, onDate]);

  const next = (by: 1 | -1) => plan && place ? stepPlace(plan, place, by) : null;
  return {
    now, today, day, plan, place, waiting, chosen, setChosen, wanted, note, setNote, words, goTo,
    beds: answer?.beds ?? null, problem: answer?.problem ?? null,
    time, setTime,
    /** The next day of this week with a place left. */
    nextDay: dayCounts.find((one) => one.date > day && one.left)?.date,
    canStep: (by: 1 | -1) => next(by) !== null,
    step: (by: 1 | -1) => { const to = next(by); if (to) { setNote(""); choose(to); } },
  };
}
export type Places = ReturnType<typeof usePlaces>;

const reads = ({ from, to }: HandSchedule, day: string) => from <= resortMidnight(day) && resortMidnight(day) < to;
const stillLooking = (day: string) => `Still looking at ${formatDate(day, { style: "short", weekday: true })}.`;

/** What stands in each therapist's day, for the sentence about a place that doesn't fit. */
function takenBy({ appointments, blocks }: Pick<ScheduleData, "appointments" | "blocks">): Taken[] {
  return [
    ...appointments.filter((one) => one.status !== "cancelled" && one.status !== "no_show").flatMap((one): Taken[] => [
      { staffId: one.staffId, from: one.start, to: one.end, what: "booking", name: firstName(one.guestName) || "a booking" },
      ...(one.blockedUntil > one.end ? [{ staffId: one.staffId, from: one.end, to: one.blockedUntil, what: "turnaround" as const, name: "" }] : []),
    ]),
    ...blocks.map((one): Taken => ({ staffId: one.staffId, from: one.start, to: one.end, what: one.kind === "break" ? "break" : "time_off", name: one.label })),
  ];
}
