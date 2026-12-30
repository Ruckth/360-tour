import { describe, expect, it } from "vitest";
import { editWeek, mergeWeeks, openWeek, planWeek, settleWeek, toggleDay, type Week, type WeekDraft, type WeekEdit } from "@/components/admin/staff-week";

/* One weekday in words: "9-18 lunch12", "off", "9-18" (no break). Sunday is 0; `rest` is every day not named. */
type Days = Partial<Record<"sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "rest", string>>;
const NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const clock = (hour: string) => `${hour.padStart(2, "0")}:00`;
function week(days: Days): Week {
  const made: Week = { workingHours: [], breaks: [] };
  NAMES.forEach((name, weekday) => {
    const text = days[name] ?? days.rest ?? "9-18 lunch12";
    if (text === "off") return;
    const [hours, ...breaks] = text.split(" ");
    const [start, end] = hours!.split("-");
    made.workingHours.push({ weekday, start: clock(start!), end: clock(end!) });
    for (const item of breaks) {
      const [, label, from] = /^([a-z]+)(\d+)$/.exec(item)!;
      made.breaks.push({ weekday, start: clock(from!), end: clock(String(Number(from) + 1)), label: label! });
    }
  });
  return made;
}
const say = (value: Week) => NAMES.map((_, weekday) => {
  const hours = value.workingHours.filter((row) => row.weekday === weekday).map((row) => `${Number(row.start.slice(0, 2))}-${Number(row.end.slice(0, 2))}`);
  const breaks = value.breaks.filter((row) => row.weekday === weekday).map((row) => `${row.label}${Number(row.start.slice(0, 2))}`);
  return hours.length ? [...hours, ...breaks].join(" ") : ["off", ...breaks].join(" ");
});
const [SUN, , TUE, , , , SAT] = NAMES.map((_, i) => i) as [number, number, number, number, number, number, number];
const lunch = (hour = 12, label = "lunch") => ({ on: true, start: clock(String(hour)), end: clock(String(hour + 1)), label });
const shift = (start: number, end: number) => ({ start: clock(String(start)), end: clock(String(end)) });

type Case = { name: string; opened?: Days; stored?: Days; tap?: number[]; edit?: Partial<WeekEdit>; saves: Days; clash?: string[] };
const cases: Case[] = [
  // Nobody else touched anything.
  { name: "nothing changed", saves: {} },
  { name: "day unticked", tap: [SAT], saves: { sat: "off" } },
  { name: "day unticked and ticked again", tap: [SAT, SAT], saves: {} },
  { name: "day added gets the usual shift and break", opened: { sat: "off" }, tap: [SAT], saves: {} },
  { name: "day added with hours changed too", opened: { sat: "off" }, tap: [SAT], edit: { shift: shift(8, 17) }, saves: { rest: "8-17 lunch12" } },
  { name: "hours changed", edit: { shift: shift(8, 18) }, saves: { rest: "8-18 lunch12" } },
  { name: "break moved", edit: { rest: lunch(14) }, saves: { rest: "9-18 lunch14" } },
  { name: "break label changed", edit: { rest: lunch(12, "rest") }, saves: { rest: "9-18 rest12" } },
  { name: "break removed", edit: { rest: { ...lunch(), on: false } }, saves: { rest: "9-18" } },
  { name: "break added where there was none", opened: { rest: "9-18", sat: "off" }, edit: { rest: lunch() }, saves: { sat: "off" } },
  // The colleague changed another day, or the other part of the same day.
  { name: "only the colleague changed", stored: { tue: "10-18 lunch15" }, saves: { tue: "10-18 lunch15" } },
  { name: "day unticked, their Tuesday break moved", tap: [SAT], stored: { tue: "9-18 lunch15" }, saves: { sat: "off", tue: "9-18 lunch15" } },
  { name: "day unticked, their Tuesday hours moved", tap: [SAT], stored: { tue: "10-18 lunch12" }, saves: { sat: "off", tue: "10-18 lunch12" } },
  { name: "day unticked, they removed every break", tap: [SAT], stored: { rest: "9-18" }, saves: { rest: "9-18", sat: "off" }, clash: ["sat day"] },
  { name: "day unticked, they took Tuesday off", tap: [SAT], stored: { tue: "off" }, saves: { sat: "off", tue: "off" } },
  { name: "day added, they changed everyone's hours and break", opened: { sat: "off" }, tap: [SAT], stored: { rest: "10-19 tea15", sat: "off" }, saves: { rest: "10-19 tea15" } },
  { name: "day added, they removed every break", opened: { sat: "off" }, tap: [SAT], stored: { rest: "9-18", sat: "off" }, saves: { rest: "9-18" } },
  { name: "label changed, their Tuesday hours moved", edit: { rest: lunch(12, "rest") }, stored: { tue: "10-18 lunch12" }, saves: { rest: "9-18 rest12", tue: "10-18 rest12" } },
  { name: "hours changed, their Tuesday break moved", edit: { shift: shift(8, 18) }, stored: { tue: "9-18 lunch15" }, saves: { rest: "8-18 lunch12", tue: "8-18 lunch15" } },
  { name: "label changed, they added a day", opened: { sat: "off" }, edit: { rest: lunch(12, "rest") }, stored: { sat: "9-13" }, saves: { rest: "9-18 rest12", sat: "9-13" } },
  // Both made the same change.
  { name: "both unticked Saturday", tap: [SAT], stored: { sat: "off" }, saves: { sat: "off" } },
  { name: "both moved the hours alike", edit: { shift: shift(8, 18) }, stored: { rest: "8-18 lunch12" }, saves: { rest: "8-18 lunch12" } },
  // The same day, differently: a clash. `saves` is mine until it is settled.
  { name: "hours changed, their Tuesday hours moved", edit: { shift: shift(8, 18) }, stored: { tue: "10-18 lunch12" }, saves: { rest: "8-18 lunch12" }, clash: ["tue hours"] },
  { name: "break moved, their Tuesday break moved", edit: { rest: lunch(14) }, stored: { tue: "9-18 lunch15" }, saves: { rest: "9-18 lunch14" }, clash: ["tue break"] },
  { name: "break removed, their Tuesday break moved", edit: { rest: { ...lunch(), on: false } }, stored: { tue: "9-18 lunch15" }, saves: { rest: "9-18" }, clash: ["tue break"] },
  { name: "day unticked, that day's break moved by them", tap: [SAT], stored: { sat: "9-18 lunch15" }, saves: { sat: "off" }, clash: ["sat day"] },
  { name: "day unticked, that day's hours moved by them", tap: [SAT], stored: { sat: "9-13 lunch12" }, saves: { sat: "off" }, clash: ["sat day"] },
  { name: "hours changed, they took Saturday off", edit: { shift: shift(8, 18) }, stored: { sat: "off" }, saves: { rest: "8-18 lunch12" }, clash: ["sat day"] },
  { name: "label changed, they took Saturday off", edit: { rest: lunch(12, "rest") }, stored: { sat: "off" }, saves: { rest: "9-18 rest12" }, clash: ["sat day"] },
  { name: "both added Saturday, differently", opened: { sat: "off" }, tap: [SAT], stored: { sat: "9-13" }, saves: {}, clash: ["sat day"] },
  // A week that is already mixed: a day that differs is never made like the others.
  { name: "mixed, day unticked", opened: { tue: "13-20 tea16", wed: "9-18" }, tap: [SAT], saves: { sat: "off", tue: "13-20 tea16", wed: "9-18" } },
  { name: "mixed, usual hours changed", opened: { tue: "13-20 tea16" }, edit: { shift: shift(8, 17) }, saves: { rest: "8-17 lunch12", tue: "13-20 tea16" } },
  { name: "mixed, usual label changed", opened: { sun: "10-16 tea13", wed: "9-18" }, edit: { rest: lunch(12, "rest") }, saves: { rest: "9-18 rest12", sun: "10-16 tea13", wed: "9-18" } },
  { name: "mixed, the first day is the different one: a day added gets the usual", opened: { sun: "10-16", sat: "off" }, tap: [SAT], saves: { sun: "10-16" } },
  { name: "mixed, two shifts on a day", opened: { tue: "9-12 15-20" }, edit: { shift: shift(8, 17) }, saves: { rest: "8-17 lunch12", tue: "9-12 15-20" } },
  { name: "mixed, they changed the different day", opened: { tue: "13-20 tea16" }, edit: { shift: shift(8, 17) }, stored: { tue: "14-20 tea16" }, saves: { rest: "8-17 lunch12", tue: "14-20 tea16" } },
];
// "9-12 15-20" is two shifts, so read that one by hand.
const read = (days: Days): Week => {
  const split = NAMES.findIndex((name) => days[name] === "9-12 15-20");
  if (split < 0) return week(days);
  const rest = week({ ...days, [NAMES[split]!]: "off" });
  return { ...rest, workingHours: [...rest.workingHours, { weekday: split, ...shift(9, 12) }, { weekday: split, ...shift(15, 20) }] };
};
const made = (item: Case): { draft: WeekDraft; stored: Week } => {
  const opened = read(item.opened ?? {}), stored = item.stored ? read({ ...item.opened, ...item.stored }) : opened;
  let draft = openWeek(opened);
  for (const day of item.tap ?? []) draft = toggleDay(draft, opened, day);
  return { draft: { ...draft, edit: { ...draft.edit, ...item.edit } }, stored };
};

describe("one weekday at a time: as opened, as stored, as edited", () => {
  it.each(cases)("$name", (item) => {
    const { draft, stored } = made(item);
    const plan = planWeek(draft, stored);
    expect(plan.clashes.map((clash) => `${NAMES[clash.weekday]} ${clash.part}`)).toEqual(item.clash ?? []);
    expect(say(plan.week)).toEqual(say(read(item.saves)));
  });

  it.each(cases.filter((item) => item.clash))("settled: $name", (item) => {
    const { draft, stored } = made(item);
    const plan = planWeek(draft, stored);
    const mine = planWeek(settleWeek(draft, stored, "mine"), stored);
    expect([mine.clashes, say(mine.week)]).toEqual([[], say(plan.week)]);
    const theirs = planWeek(settleWeek(draft, stored, "theirs"), stored);
    expect(theirs.clashes).toEqual([]);
    const clashing = new Set(plan.clashes.map((clash) => clash.weekday));
    say(theirs.week).forEach((day, weekday) => expect(day).toBe(clashing.has(weekday) ? say(stored)[weekday] : say(plan.week)[weekday]));
  });

  it("settling keeps the other part of the day that was mine", () => {
    const opened = week({}), stored = week({ tue: "10-18 lunch12" });
    const draft: WeekDraft = { ...openWeek(opened), edit: { on: [], off: [], shift: shift(8, 18), rest: lunch(12, "rest") } };
    expect(say(planWeek(settleWeek(draft, stored, "theirs"), stored).week)[TUE]).toBe("10-18 rest12");
  });

  it("another change by the colleague after mine was kept is a clash again", () => {
    const opened = week({}), stored = week({ tue: "10-18 lunch12" });
    const kept = settleWeek({ ...openWeek(opened), edit: { on: [], off: [], shift: shift(8, 18) } }, stored, "mine");
    expect(planWeek(kept, week({ tue: "11-18 lunch12" })).clashes.map((clash) => clash.weekday)).toEqual([TUE]);
  });

  it("values passed on the way to another do not swallow a day that has them", () => {
    const stored = week({ tue: "10-18 lunch12" });
    let draft = openWeek(stored);
    for (const start of [10, 8]) draft = { ...draft, edit: { ...draft.edit, shift: shift(start, 18) } };
    expect(say(planWeek(draft, stored).week)).toEqual(say(week({ rest: "8-18 lunch12", tue: "10-18 lunch12" })));
  });

  it("a value set back to what the form opened with is mine, when a colleague changed it for everyone meanwhile", () => {
    const opened = week({}), touched = editWeek(openWeek(opened), opened, { shift: shift(9, 18) });
    const noBreak = week({ rest: "9-18" });
    expect(say(planWeek(editWeek(touched, noBreak, { rest: lunch() }), noBreak).week)).toEqual(say(opened));
    const later = week({ rest: "10-18 lunch12" });
    expect(say(planWeek(editWeek(touched, later, { shift: shift(9, 18) }), later).week)).toEqual(say(opened));
    // What only they changed stays theirs through it.
    const both = week({ rest: "9-18", tue: "11-18" });
    expect(say(planWeek(editWeek(touched, both, { rest: lunch() }), both).week)).toEqual(say(week({ tue: "11-18 lunch12" })));
  });

  it("a tap answers what a colleague just turned on or off", () => {
    const opened = week({ sun: "off" });
    // They took Saturday off and added Sunday; tapping both turns them round.
    const stored = week({ sat: "off", sun: "10-16" });
    let draft = toggleDay(openWeek(opened), stored, SAT);
    draft = toggleDay(draft, stored, SUN);
    expect(planWeek(draft, stored)).toMatchObject({ clashes: [] });
    expect(say(planWeek(draft, stored).week)).toEqual(say(week({ sun: "off" })));
  });
});

it("for any three versions of any day: theirs stays unless I changed it, mine stays unless they did, and both is a clash", () => {
  const kinds = ["off", "9-18 lunch12", "10-18 lunch12", "9-18 tea15", "9-18"];
  for (const was of kinds) for (const theirs of kinds) for (const mine of kinds) {
    const { week: merged, clashes } = mergeWeeks(week({ tue: was }), week({ tue: theirs }), week({ tue: mine }));
    const tuesday = say(merged)[TUE];
    if (mine === was) expect([clashes.length, tuesday]).toEqual([0, theirs]);
    else if (theirs === was || theirs === mine) expect([clashes.length, tuesday]).toEqual([0, mine]);
    // No clash although the day differs three ways: then for the hours, and for the break, only one of us changed it, or both alike.
    else if (!clashes.length) {
      expect([was, theirs, mine]).not.toContain("off");
      const part = (day: string, index: number) => day.split(" ")[index] ?? "";
      const merge = (index: number) => {
        const [before, yours, ours] = [was, theirs, mine].map((day) => part(day, index));
        expect(ours === before || yours === before || ours === yours).toBe(true);
        return ours === before ? yours : ours;
      };
      expect(tuesday).toBe([merge(0), merge(1)].filter(Boolean).join(" "));
    }
    // Never any other day.
    expect(say(merged).filter((_, day) => day !== TUE)).toEqual(say(week({})).filter((_, day) => day !== TUE));
  }
});
