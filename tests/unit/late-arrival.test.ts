import { expect, it } from "vitest";
import { todayGroups } from "@/components/admin/TodayStrip";
import { stayStatusReason } from "convex/shared/stayStatus";
import { lateArrivalDay, resortDateTime } from "convex/shared/time";

/** An instant on the Bangkok clock. The process time zone plays no part: run this under any TZ. */
const at = (date: string, time: string) => resortDateTime(date, time);

it.each([
  ["2026-12-31", "23:59", "2026-12-31"],
  ["2027-01-01", "00:00", "2026-12-31"],
  ["2027-01-01", "00:10", "2026-12-31"],
  ["2027-01-01", "05:59", "2026-12-31"],
  ["2027-01-01", "06:00", "2027-01-01"],
  ["2027-01-01", "06:59", "2027-01-01"],
  ["2027-01-01", "07:00", "2027-01-01"],
  ["2027-02-28", "00:00", "2027-02-27"],
  ["2027-02-28", "00:10", "2027-02-27"],
  ["2027-02-28", "05:59", "2027-02-27"],
  ["2027-02-28", "06:00", "2027-02-28"],
  ["2027-02-28", "06:59", "2027-02-28"],
  ["2027-02-28", "07:00", "2027-02-28"],
  ["2027-02-28", "23:59", "2027-02-28"],
  ["2027-03-01", "00:10", "2027-02-28"],
  ["2027-03-01", "05:59", "2027-02-28"],
  ["2027-03-01", "06:00", "2027-03-01"],
])("a late arrival at %s %s belongs to %s", (date, time, day) => {
  expect(lateArrivalDay(at(date, time))).toBe(day);
});

type Stay = Parameters<typeof todayGroups>[0][number];
const stay = (guestName: string, checkIn: string, checkOut: string, more: Partial<Stay> = {}) =>
  ({ guestName, checkIn, checkOut, status: "confirmed", villaDue: 0, spaDue: 0, ...more }) as Stay;
const names = (rows: Stay[]) => rows.map((row) => row.guestName);

const newYear = [
  stay("Eve", "2026-12-31", "2027-01-03"),
  stay("Thirtieth", "2026-12-30", "2027-01-03"),
  stay("Today", "2027-01-01", "2027-01-03"),
  stay("Across", "2026-12-30", "2027-01-02", { stayStatus: "checked_in" }),
];

it("keeps last night’s guest in Arriving until 06:00", () => {
  // 00:10 on New Year's Day.
  const groups = todayGroups(newYear, "2027-01-01", "2026-12-31");
  expect(names(groups.arriving)).toEqual(["Eve", "Today"]);
  expect(names(groups.notArrived)).toEqual(["Thirtieth"]);
  expect(names(groups.inHouse)).toEqual(["Across"]);
});

it("moves them to Did not arrive from 06:00", () => {
  const groups = todayGroups(newYear, "2027-01-01", "2027-01-01");
  expect(names(groups.arriving)).toEqual(["Today"]);
  expect(names(groups.notArrived)).toEqual(["Eve", "Thirtieth"]);
});

it("counts a guest said to be still coming as arriving for that hotel day only", () => {
  const rows = [stay("Late", "2026-12-30", "2027-01-03", { stillComingOn: "2026-12-31" })];
  expect(names(todayGroups(rows, "2027-01-01", "2026-12-31").arriving)).toEqual(["Late"]);
  expect(names(todayGroups(rows, "2027-01-01", "2026-12-31").notArrived)).toEqual([]);
  expect(names(todayGroups(rows, "2027-01-01", "2027-01-01").notArrived)).toEqual(["Late"]);
});

it("keeps a departed guest who still owes, and was never recorded as leaving, in Leaving", () => {
  const rows = [
    stay("Owes", "2026-12-20", "2026-12-22", { villaDue: 500 }),
    stay("Paid", "2026-12-20", "2026-12-22"),
    stay("Gone", "2026-12-20", "2026-12-22", { villaDue: 500, stayStatus: "checked_out" }),
    stay("Held", "2026-12-20", "2026-12-22", { villaDue: 500, status: "pending" }),
  ];
  const groups = todayGroups(rows, "2027-01-01", "2027-01-01");
  expect(names(groups.leaving)).toEqual(["Owes"]);
  // The money tile keeps counting today’s guests only.
  expect(names(groups.balanceDue)).toEqual([]);
});

it.each([
  // Checking in last night's guest needs no reason until 06:00; check-out stays on the calendar day.
  ["checked_in", "2027-01-01", "2026-12-31", null],
  ["checked_in", "2027-01-01", "2027-01-01", "timing"],
] as const)("%s on %s, hotel day %s → %s", (next, today, lateDay, reason) => {
  expect(stayStatusReason({ checkIn: "2026-12-31", checkOut: "2027-01-03" }, next, { today, lateDay })).toBe(reason);
});

it("still takes today’s guest without a reason after midnight, and asks about a late check-out", () => {
  expect(stayStatusReason({ checkIn: "2027-01-01", checkOut: "2027-01-03" }, "checked_in", { today: "2027-01-01", lateDay: "2026-12-31" })).toBeNull();
  expect(stayStatusReason({ stayStatus: "checked_in", checkIn: "2026-12-30", checkOut: "2026-12-31" }, "checked_out", { today: "2027-01-01", lateDay: "2026-12-31" })).toBe("timing");
});

const lists = (groups: ReturnType<typeof todayGroups>) => ({ notArrived: names(groups.notArrived), arriving: names(groups.arriving), leaving: names(groups.leaving) });

it("lists a stay whose check-out day has come, and that nobody recorded, in Leaving only", () => {
  const rows = [
    stay("Ended", "2026-12-28", "2026-12-30"),
    stay("Held", "2026-12-28", "2026-12-30", { stillComingOn: "2027-01-01" }),
    stay("Leaves today", "2026-12-31", "2027-01-01"),
    stay("Owes", "2026-12-01", "2026-12-02", { villaDue: 500 }),
    stay("Owes older", "2026-11-30", "2026-12-01", { villaDue: 500 }),
    stay("Paid older", "2026-12-20", "2026-12-25"),
    stay("Still here", "2026-12-30", "2027-01-03"),
  ];
  expect(lists(todayGroups(rows, "2027-01-01", "2027-01-01"))).toEqual({ notArrived: ["Still here"], arriving: [], leaving: ["Ended", "Held", "Leaves today", "Owes"] });
});

it("keeps a one-night guest in Arriving, not also in Leaving, until 06:00", () => {
  const rows = [stay("Night", "2026-12-31", "2027-01-01")];
  expect(lists(todayGroups(rows, "2027-01-01", "2026-12-31"))).toEqual({ notArrived: [], arriving: ["Night"], leaving: [] });
  expect(lists(todayGroups(rows, "2027-01-01", "2027-01-01"))).toEqual({ notArrived: [], arriving: [], leaving: ["Night"] });
});
