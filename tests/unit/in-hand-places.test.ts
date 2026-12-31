import { openRanges, type Choosing, type Therapist } from "convex/shared/places";
import type { FirstPlace } from "convex/shared/siteSettings";
import { resortDateTime, resortMidnight } from "convex/shared/time";
import { describe, expect, it } from "vitest";
import { firstOf, nearestPlace, placeAt, placesLeft, planDay, startIn, stepPlace, stretchesOf, tilesByDay, tilesOf, TIMES, whyNever, whyNot, withWishes, type HandDay, type HandPerson, type TimeWish } from "@/lib/admin/in-hand/places";

const DATE = "2026-11-12", MIN = 60_000, midnight = resortMidnight(DATE);
const at = (time: string) => resortDateTime(DATE, time);
const hm = (start: number) => { const all = (start - midnight) / MIN; return `${String(Math.floor(all / 60)).padStart(2, "0")}:${String(all % 60).padStart(2, "0")}`; };
const CHOOSING: Choosing = { rule: "soonest", shortestMs: 60 * MIN };

const therapist = (id: string, massages: number, ...free: [string, string][]): Therapist => ({ id, name: id, massages, free: free.map(([from, to]) => [at(from), at(to)]) });
/** `length` and turnaround in minutes. */
const person = (length: number, can: string[], turnaround = 15): HandPerson => ({ occupyMs: (length + turnaround) * MIN, turnaroundMs: turnaround * MIN, can });
const quarters = Array.from({ length: 96 }, (_, i) => midnight + i * 15 * MIN);
/** The day as the server sends it. */
const dayOf = (people: HandPerson[], therapists: Therapist[], starts: readonly number[] = quarters): HandDay => {
  const open = openRanges(people, therapists, starts);
  return { date: DATE, rostered: true, short: [], therapists: therapists.map((one) => ({ ...one, open: open.get(one.id) ?? [] })) };
};
const plan = (people: HandPerson[], therapists: Therapist[], options: { time?: TimeWish; since?: string; choosing?: Choosing; wishes?: (string | undefined)[] } = {}) =>
  planDay(dayOf(people, therapists), withWishes(people, options.wishes ?? []), options.choosing ?? CHOOSING, { time: options.time ?? "any", since: at(options.since ?? "00:00") });

describe("the empty places", () => {
  const nok = therapist("Nok", 2, ["10:00", "14:00"]), ploy = therapist("Ploy", 1, ["12:00", "15:30"]);
  const one = [person(90, ["Nok", "Ploy"])];

  it("cuts a long stretch into as many as fit, each as long as the massage", () => {
    const tiles = tilesOf(plan(one, [nok, ploy]), []);
    expect(tiles.map((tile) => `${tile.staffId} ${hm(tile.start)} ${hm(tile.end)} ${hm(tile.until)}`)).toEqual(["Nok 10:00 11:30 11:45", "Nok 11:45 13:15 13:30", "Ploy 12:00 13:30 13:45", "Ploy 13:45 15:15 15:30"]);
    expect(placesLeft(plan(one, [nok, ploy]))).toBe(4);
  });

  it("regroups them around the chosen one, which is drawn by itself", () => {
    const day = plan(one, [nok, ploy]), held = placeAt(day, { start: at("12:15"), staffId: "Nok" })!;
    expect(tilesOf(day, [held.start], held.pieces).map((tile) => `${tile.staffId} ${hm(tile.start)}`)).toEqual(["Nok 10:30", "Ploy 12:15"]);
  });

  it("keeps to quarter hours when a turnaround ends between two of them", () => {
    const tiles = tilesOf(plan([person(60, ["Nok"], 10)], [nok]), []);
    expect(tiles.map((tile) => hm(tile.start))).toEqual(["10:00", "11:15", "12:30"]);
  });

  it("offers nothing that has passed, and nothing outside the time asked for", () => {
    expect(tilesOf(plan(one, [nok], { since: "10:20" }), []).map((tile) => hm(tile.start))).toEqual(["10:30", "12:15"]);
    expect(tilesOf(plan(one, [nok, ploy], { time: "after12" }), []).map((tile) => hm(tile.start))).toEqual(["12:00", "12:00", "13:45"]);
    expect(tilesOf(plan(one, [nok, ploy], { time: "before12" }), []).map((tile) => hm(tile.start))).toEqual(["10:00", "11:45"]);
  });

  it("shows two people only where both can start together, and switches who takes whom with the column", () => {
    const two = [person(90, ["Nok", "Ploy"]), person(60, ["Nok", "Ploy"])];
    const day = plan(two, [nok, ploy]);
    expect([...day.open].map(([id, ranges]) => `${id} ${ranges.map(({ first, last }) => `${hm(first)}-${hm(last)}`)}`)).toEqual(["Nok 12:00-12:45", "Ploy 12:00-12:45"]);
    expect(firstOf(day)?.pieces.map((piece) => `${piece.staffId} ${hm(piece.start)} ${hm(piece.end)}`)).toEqual(["Nok 12:00 13:30", "Ploy 12:00 13:00"]);
    expect(placesLeft(day)).toBe(1);
  });

  it("follows a guest's wish for a therapist", () => {
    const day = plan(one, [nok, ploy], { wishes: ["Ploy"] });
    expect(firstOf(day)?.staffIds).toEqual(["Ploy"]);
    expect(tilesOf(day, []).map((tile) => tile.staffId)).toEqual(["Ploy", "Ploy"]);
  });
});

describe("a week of days", () => {
  it("cuts each day by itself, only once, and knows a day that hasn't arrived", () => {
    const nok = therapist("Nok", 0, ["10:00", "14:00"]), day = plan([person(90, ["Nok"])], [nok]), on = tilesByDay(new Map([[DATE, day]]));
    expect(on(DATE)).toEqual(tilesOf(day, []));
    expect(on(DATE)).toBe(on(DATE));
    expect(on("2026-11-13")).toEqual([]);
  });
});

describe("a break", () => {
  const nok = therapist("Nok", 2, ["10:05", "12:10"], ["15:00", "15:30"]), ploy = therapist("Ploy", 1, ["12:00", "12:20"]);
  const day = plan([person(30, ["Nok", "Ploy"], 0)], [nok, ploy], { since: "09:00" }), drawn = stretchesOf(day);

  it("draws each free stretch once, from its first quarter hour to the end of its last", () => {
    expect(drawn.map((one) => `${one.staffId} ${hm(one.start)}-${hm(one.until)}, last ${hm(one.last!)}`)).toEqual(["Nok 10:15-12:00, last 11:30", "Nok 15:00-15:30, last 15:00"]);
    expect(tilesByDay(new Map([[DATE, day]]), true)(DATE)).toEqual(drawn);
  });

  it("starts at the quarter hour that was pressed, and always at one that is open", () => {
    expect(["09:00", "10:15", "10:29", "11:03", "11:40", "11:59", "13:00"].map((time) => hm(startIn(drawn[0], at(time))))).toEqual(["10:15", "10:15", "10:15", "11:00", "11:30", "11:30", "11:30"]);
    for (const stretch of drawn) for (let press = stretch.start; press < stretch.until; press += 5 * MIN) expect(placeAt(day, { start: startIn(stretch, press), staffId: stretch.staffId })).not.toBeNull();
    // An ordinary place has one start, wherever it is pressed.
    expect(startIn({ start: at("10:00") }, at("10:50"))).toBe(at("10:00"));
  });
});

describe("the closest place", () => {
  const nok = therapist("Nok", 2, ["10:00", "12:00"], ["15:00", "18:00"]), ploy = therapist("Ploy", 1, ["12:00", "14:00"]);
  const day = plan([person(60, ["Nok", "Ploy"])], [nok, ploy]);
  const where = (place: ReturnType<typeof nearestPlace>) => place && `${place.staffIds.join("+")} ${hm(place.start)}`;

  it("stays in the column somebody tapped", () => {
    expect(where(nearestPlace(day, { start: at("12:30"), staffId: "Nok" }, "therapist"))).toBe("Nok 10:45");
    expect(where(nearestPlace(day, { start: at("13:00"), staffId: "Nok" }, "therapist"))).toBe("Nok 15:00");
  });
  it("keeps the time when the massage changed, and the therapist when that is as close", () => {
    expect(where(nearestPlace(day, { start: at("12:30"), staffId: "Nok" }, "time"))).toBe("Ploy 12:30");
    expect(where(nearestPlace(day, { start: at("16:00"), staffId: "Nok" }, "time"))).toBe("Nok 16:00");
  });
  it("goes to anybody when the therapist has no place at all", () => {
    expect(where(nearestPlace(day, { start: at("12:30"), staffId: "Mali" }, "therapist"))).toBe("Ploy 12:30");
  });
  it("steps through the quarter hours of the same therapist, then to the others", () => {
    const from = placeAt(day, { start: at("10:45"), staffId: "Nok" })!;
    expect(where(stepPlace(day, from, 1))).toBe("Nok 15:00");
    expect(where(stepPlace(day, from, -1))).toBe("Nok 10:30");
    expect(where(stepPlace(day, placeAt(day, { start: at("16:45"), staffId: "Nok" })!, 1))).toBe(null);
    expect(where(stepPlace(day, placeAt(day, { start: at("12:00"), staffId: "Ploy" })!, -1))).toBe("Nok 10:45");
  });
});

describe("why a place doesn't fit", () => {
  const nok = therapist("Nok", 2, ["10:00", "14:00"], ["15:15", "15:45"], ["16:45", "18:00"]), mali = therapist("Mali", 0);
  const people = [person(60, ["Nok", "Ploy"])];
  const facts = {
    now: at("10:20"), time: "any" as TimeWish, service: "Thai massage",
    taken: [
      { staffId: "Nok", from: at("14:00"), to: at("15:00"), what: "booking" as const, name: "Anna" }, { staffId: "Nok", from: at("15:00"), to: at("15:15"), what: "turnaround" as const, name: "" },
      { staffId: "Nok", from: at("15:45"), to: at("16:45"), what: "break" as const, name: "Break" },
    ],
    shifts: [{ staffId: "Nok", start: at("10:00"), end: at("18:00") }, { staffId: "Mali", start: at("10:00"), end: at("18:00") }],
  };
  const why = (time: string, staffId = "Nok", more: Partial<typeof facts & { only: string }> = {}) => whyNot(plan(people, [nok, mali], { time: more.time, since: "10:20" }), { start: at(time), staffId }, staffId, { ...facts, ...more });

  it("says it the way somebody at the desk would", () => {
    expect(why("14:30")).toBe("Nok has Anna 14:00 to 15:00.");
    expect(why("15:00")).toBe("Nok gets the room ready until 15:15.");
    expect(why("16:00")).toBe("Nok is on a break 15:45 to 16:45.");
    expect(why("15:15")).toBe("Only 30 min free with Nok here.");
    expect(why("13:15")).toBe("Only 45 min free with Nok here.");
    expect(why("17:15")).toBe("Nok finishes at 18:00.");
    expect(why("09:00", "Nok", { now: at("08:00") })).toBe("Nok starts at 10:00.");
    expect(why("19:00")).toBe("Nok finishes at 18:00.");
    expect(why("10:15")).toBe("That time has passed.");
    expect(why("11:00", "Mali")).toBe("Mali doesn’t do Thai massage.");
    expect(why("11:00", "Mali", { only: "Nok" })).toBe("This is for Nok only.");
    expect(why("11:00", "Dao")).toBe("Dao is off today.");
    expect(why("11:00", "Nok", { time: "after12" })).toBe("Outside the time the guest asked for.");
  });

  it("says it once for a whole day in the week, and nothing when only the hour is wrong", () => {
    const day = plan(people, [nok, mali]), never = (id: string, more: Partial<typeof facts & { only: string }> = {}) => whyNever(day, id, id, { ...facts, ...more });
    expect(never("Nok")).toBeNull();
    expect(never("Mali")).toBe("Mali doesn’t do Thai massage.");
    expect(never("Mali", { only: "Nok" })).toBe("This is for Nok only.");
    expect(never("Dao")).toBe("Dao is off today.");
    expect(never("Dao", { now: at("10:20") - 24 * 60 * MIN })).toBe("Dao is off that day.");
  });
});

/*
 * A second, plain rule, written apart from the real one: minute by minute, everybody tried with everybody.
 */
function random(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}
function plainlyFits(people: HandPerson[], therapists: Therapist[], start: number, must?: string): boolean {
  const free = (id: string, ms: number) => {
    const one = therapists.find((other) => other.id === id);
    for (let minute = start; minute < start + ms; minute += 5 * MIN) if (!one?.free.some(([from, to]) => from <= minute && minute + 5 * MIN <= to)) return false;
    return true;
  };
  const tryAll = (i: number, used: string[]): boolean => i === people.length ? !must || used.includes(must)
    : people[i].can.some((id) => !used.includes(id) && free(id, people[i].occupyMs) && tryAll(i + 1, [...used, id]));
  return tryAll(0, []);
}

describe("on random days", () => {
  it("draws only places that fit by a plain rule, leaves none out, and marks the one the save picks", () => {
    const next = random(20261230), pick = <T,>(of: readonly T[]) => of[Math.floor(next() * of.length)];
    const names = ["Nok", "Ploy", "Mali", "Dao", "Fern"];
    let drawn = 0, groups = 0;
    for (let round = 0; round < 900; round++) {
      const team = names.slice(0, 1 + Math.floor(next() * 5)).map((id): Therapist => {
        const free: [number, number][] = [];
        let cursor = midnight + (9 + Math.floor(next() * 3)) * 60 * MIN;
        while (cursor < midnight + 20 * 60 * MIN) {
          const to = cursor + (6 + Math.floor(next() * 40)) * 5 * MIN;
          free.push([cursor, to]);
          cursor = to + (3 + Math.floor(next() * 24)) * 5 * MIN;
        }
        return { id, name: id, massages: Math.floor(next() * 4), free };
      });
      const people = Array.from({ length: 1 + Math.floor(next() * Math.min(3, team.length)) }, () => person(pick([45, 60, 90, 120]), names.filter(() => next() < 0.75), pick([0, 10, 15])));
      const wishes = people.map((one) => next() < 0.2 ? pick(one.can) : undefined), asked = withWishes(people, wishes);
      const time = pick(Object.keys(TIMES) as TimeWish[]), since = midnight + Math.floor(next() * 15 * 60) * MIN, rule = pick<FirstPlace>(["soonest", "fill_gaps", "fair_turns"]);
      const day = planDay(dayOf(people, team), asked, { rule, shortestMs: 60 * MIN }, { time, since });
      const wanted = quarters.filter((start) => start >= since && start >= midnight + TIMES[time].from * 60 * MIN && (TIMES[time].to === 24 || start < midnight + TIMES[time].to * 60 * MIN));
      expect(day.starts.filter((start) => plainlyFits(asked, team, start))).toEqual(wanted.filter((start) => plainlyFits(asked, team, start)));
      const first = firstOf(day), chosen = next() < 0.5 ? first : nearestPlace(day, { start: pick(quarters), staffId: pick(names) }, "therapist");
      const tiles = tilesOf(day, chosen ? [chosen.start] : [], chosen?.pieces);
      if (first) expect(plainlyFits(asked, team, first.start)).toBe(true);
      else expect(wanted.some((start) => plainlyFits(asked, team, start))).toBe(false);
      for (const tile of tiles) {
        drawn++;
        expect(plainlyFits(asked, team, tile.start, tile.staffId)).toBe(true);
        expect(tile.start).toBeGreaterThanOrEqual(since);
        // Pressing it gives exactly what it says.
        expect(placeAt(day, tile)?.pieces).toContainEqual({ person: tile.person, staffId: tile.staffId, start: tile.start, end: tile.end, until: tile.until });
      }
      // In one column nothing lies over anything else.
      for (const id of names) {
        const column = [...tiles, ...(chosen?.pieces ?? [])].filter((piece) => piece.staffId === id).sort((a, b) => a.start - b.start);
        for (let i = 1; i < column.length; i++) expect(column[i].start).toBeGreaterThanOrEqual(column[i - 1].until);
      }
      // Every start somebody could take is under a place, or so close to one that nothing more fits.
      for (const [id, ranges] of day.open) for (const { first: from } of ranges) {
        const until = placeAt(day, { start: from, staffId: id })!.pieces.find((piece) => piece.staffId === id)!.until;
        expect([...tiles, ...(chosen?.pieces ?? [])].some((piece) => piece.staffId === id && piece.start < until && piece.until > from)).toBe(true);
      }
      if (people.length > 1 && chosen) groups++;
    }
    expect(drawn).toBeGreaterThan(1500);
    expect(groups).toBeGreaterThan(50);
  });
});
