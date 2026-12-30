import { TZDate } from "@date-fns/tz";
import { addDays, addMonths, addWeeks, differenceInCalendarDays, differenceInMinutes, endOfMonth, format, isSameDay, set, startOfDay, startOfMonth, startOfWeek, startOfYear, subMonths } from "date-fns";
import { afterAll, expect, it } from "vitest";
import { ResortDate, resortDate } from "@/shared/format/resort-date";

/* The calendar and every staff date read this in place of the library's TZDate: it must answer the same, on any device. */

const ZONE = "Asia/Bangkok";
const HOME = process.env.TZ;
afterAll(() => { process.env.TZ = HOME; });

let seed = 20270101;
const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
const moments = Array.from({ length: 400 }, () => Date.UTC(1995 + next(60), next(12), 1 + next(28), next(24), next(60), next(60), next(1000)))
  // Either side of midnight, a month, a year and a leap day in Bangkok.
  .concat(["2027-12-31T16:59:59.999Z", "2027-12-31T17:00:00Z", "2028-02-28T17:00:00Z", "2028-02-29T16:59:00Z", "2027-03-14T07:30:00Z", "2027-03-28T01:00:00Z"].map((text) => Date.parse(text)));

const reads: Record<string, (date: Date) => unknown> = {
  parts: (d) => [d.getFullYear(), d.getMonth(), d.getDate(), d.getDay(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds(), d.getTimezoneOffset(), d.getTime(), d.getUTCDate()],
  format: (d) => format(d, "EEEE d MMMM yyyy HH:mm:ss.SSS xxx I R do B"),
  text: (d) => [d.toISOString(), d.toString(), d.toDateString(), d.toTimeString(), JSON.stringify(d), `${d.toLocaleString("en-GB")} ${d.toLocaleDateString("th-TH")} ${d.toLocaleTimeString("en-US", { timeStyle: "short" })}`],
  steps: (d) => [startOfDay(d), startOfWeek(d), startOfWeek(d, { weekStartsOn: 1 }), startOfMonth(d), endOfMonth(d), startOfYear(d), addDays(d, 40), addDays(d, -1), addWeeks(d, 3), addMonths(d, 1), subMonths(d, 13)].map((date) => date.toISOString()),
  set: (d) => set(d, { year: 2031, month: 1, date: 31, hours: 25, minutes: -5 }).toISOString(),
  between: (d) => [differenceInCalendarDays(d, startOfMonth(d)), differenceInMinutes(addDays(startOfDay(d), 1), startOfDay(d)), isSameDay(d, addDays(d, 1))],
  changed: (d) => {
    const own = addDays(d, 0);
    return [own.setFullYear(2029, 1, 29), own.setMonth(13), own.setDate(0), own.setHours(23, 59, 58, 7), own.setMinutes(61), own.setSeconds(-1), own.setMilliseconds(1500), own.setTime(d.getTime()), own.setUTCHours(3), own.toISOString()];
  },
};

it.each(["UTC", "Asia/Bangkok", "America/New_York", "Australia/Lord_Howe"])("answers as the library's date in Bangkok on a device in %s", (device) => {
  process.env.TZ = device;
  for (const moment of moments) for (const [name, read] of Object.entries(reads)) {
    expect(read(new ResortDate(moment)), `${name} at ${moment}`).toEqual(read(new TZDate(moment, ZONE)));
  }
});

it("stays a resort date through date-fns, and an unreadable date stays unreadable", () => {
  expect(addMonths(new ResortDate(moments[0]), 1)).toBeInstanceOf(ResortDate);
  expect(format(moments[0], "d MMM HH:mm", { in: resortDate })).toBe(format(new TZDate(moments[0], ZONE), "d MMM HH:mm"));
  expect(resortDate("nonsense").getFullYear()).toBeNaN();
});
