import { addDays, endOfMonth, startOfMonth, startOfWeek } from "date-fns";
import { addDaysIso } from "convex/shared/dates";
import { yearBefore } from "convex/shared/occupancy";
import { DAY_MS, resortMidnight, resortTodayIso } from "convex/shared/time";
import { isoDate } from "@/lib/admin/booking-calendar-events";
import { readKept } from "@/lib/react/kept-for-tab";

/*
 * The days each calendar opens on, for each of its views: what the calendar itself then says it shows, so its first
 * question is the one it stays with, and the menu can ask it before the page opens.
 */
export const HOTEL_VIEWS = ["month", "resource", "agenda"] as const;
export const STAFF_VIEWS = ["resource", "week", "agenda"] as const;
type HotelView = (typeof HOTEL_VIEWS)[number];
type StaffView = (typeof STAFF_VIEWS)[number];
/** The view this person last chose, else the one that fits the screen. */
export const hotelView = (saved: string | undefined, phone: boolean): HotelView => HOTEL_VIEWS.find((view) => view === saved) ?? (phone ? "agenda" : "month");
export const staffView = (saved: string | undefined, phone: boolean): StaffView => STAFF_VIEWS.find((view) => view === saved) ?? (phone ? "agenda" : "resource");

/** The day somebody left this calendar on in this tab (use-shown-date.ts keeps it, until that day is over). */
export const dateLeftOn = (calendar: "hotel" | "spa", owner: string, today: string) => readKept(`date:${calendar}`, owner, today);

/** Nights across in the Villas view: on a phone as many as a finger can still tell apart. */
export const villaNights = (phone: boolean) => (phone ? 7 : 14);
/** Days in the Hotel list. */
export const HOTEL_LIST_DAYS = 14;
/** Days in the Spa list: one on a phone. `listSchedule` serves at most 14. */
export const staffListDays = (phone: boolean) => (phone ? 1 : 7);
/** The spa week starts today, so all of it is still ahead: the weekday the calendar counts its weeks from. */
export const staffWeekStartsOn = (today: string) => new Date(`${today}T00:00:00Z`).getUTCDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * What the hotel calendar asks for the days it shows: one day more on each side, for a stay's last night and the morning
 * it leaves. The Villas view counts its nights, so it asks for the same ones last year too.
 */
export function hotelAsks(view: HotelView, start: Date, end: Date) {
  const days = { from: isoDate(addDays(start, -1)), to: isoDate(addDays(end, 1)) };
  return view === "resource" ? { ...days, before: yearBefore({ from: isoDate(start), to: isoDate(end) }) } : days;
}
export function hotelDays(view: HotelView, phone: boolean, day?: string) {
  const first = day ? new Date(`${day}T00:00:00`) : new Date();
  if (view === "month") return hotelAsks(view, startOfWeek(startOfMonth(first)), addDays(startOfWeek(endOfMonth(first)), 7));
  return hotelAsks(view, first, addDays(first, view === "agenda" ? HOTEL_LIST_DAYS : villaNights(phone)));
}

export function staffDays(view: StaffView, phone: boolean, day?: string) {
  const today = day ?? resortTodayIso(), midnight = resortMidnight(today);
  return { from: midnight, to: midnight + (view === "week" ? 7 : view === "agenda" ? staffListDays(phone) : 1) * DAY_MS };
}

/**
 * Today's stays, on Today and on the strip above Hotel: a week back, so a guest who never came stays listed until somebody says what happened, also
 * after their last night.
 */
export function todayBookingArgs(today: string) {
  return { from: addDaysIso(today, -7), to: addDaysIso(today, 1), bookingsOnly: true, includeRecordedStays: true };
}
