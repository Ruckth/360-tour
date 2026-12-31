// @vitest-environment happy-dom
import type { Id } from "convex/_generated/dataModel";
import type { Range } from "convex/shared/schedule";
import { resortDateTime } from "convex/shared/time";
import { timeUse } from "convex/shared/timeUse";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RosterTimeUse } from "@/components/admin/RosterTimeUse";

/* "Time booked" on the Roster: a bar per therapist, their free times, and a booking started from one. */

const state = vi.hoisted(() => ({ mayBook: true }));
vi.mock("@/platform/link", () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement("a", props, children) }));
vi.mock("@/components/admin/SiteStayDetails", () => ({ useMayBook: () => state.mayBook }));

const dates = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
const at = (date: string, time: string) => resortDateTime(date, time);
const span = (date: string, from: string, to: string): Range => [at(date, from), at(date, to)];
const week: Range = [at(dates[0], "00:00"), at("2026-12-07", "00:00")];
const staff = ["Mali", "Nok"].map((name) => ({ _id: `staff-${name}` as Id<"staff">, name, role: "Therapist", color: "#abc", avatarUrl: undefined }));
const time = [
  { staffId: staff[0]._id, ...timeUse(week, [span(dates[0], "09:00", "17:00"), span(dates[1], "09:00", "17:00")], [], [
    { start: at(dates[1], "10:00"), end: at(dates[1], "14:00"), blockedUntil: at(dates[1], "14:05") },
  ]) },
  { staffId: staff[1]._id, ...timeUse(week, [], [], []) },
];

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T09:20:00+07:00"));
  state.mayBook = true;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const show = () => act(async () => root.render(createElement(RosterTimeUse, { staff, time, dates, shownDay: dates[1] })));
const row = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label^="${name}:"]`)!;
const press = (element: HTMLElement) => act(async () => element.click());
const free = () => [...document.querySelectorAll('ul[aria-label="Mali’s free times"] li')].map((item) => item.textContent);

it("shows the share of shift hours booked, in staff order, and says when there is no shift", async () => {
  await show();
  expect([...document.querySelectorAll("li > button")].map((button) => button.textContent)).toEqual(["Mali25%", "NokNo shifts–"]);
  expect(row("Mali").getAttribute("aria-label")).toBe("Mali: 25% booked. 4 h booked and 5 min turnaround of 16 h on shift. Free times");
});

it("opens a therapist’s free times of the day, from the next quarter hour, each starting a booking there", async () => {
  await show();
  await press(row("Mali"));
  // Free from 09:00, and it is 09:20; free from 14:05. A booking starts on the quarter hour.
  expect(free()).toEqual(["09:30–10:0030 minBook ", "14:15–17:002 h 45 minBook "]);
  const links = [...document.querySelectorAll('ul[aria-label="Mali’s free times"] a')].map((link) => link.getAttribute("href"));
  expect(links).toEqual([
    "/admin/staff/calendar?date=2026-12-01&staff=staff-Mali&at=09%3A30&new=1",
    "/admin/staff/calendar?date=2026-12-01&staff=staff-Mali&at=14%3A15&new=1",
  ]);
  await press([...document.querySelectorAll<HTMLButtonElement>('[aria-label="Day of the free times"] button')][0]);
  expect(document.body.textContent).toContain("This day is over.");
});

it("still offers tonight’s time after midnight, on the day it now is", async () => {
  vi.setSystemTime(new Date("2026-12-02T00:20:00+07:00"));
  const late = [{ staffId: staff[0]._id, ...timeUse(week, [[at(dates[1], "18:00"), at(dates[2], "02:00")]], [], []) }];
  await act(async () => root.render(createElement(RosterTimeUse, { staff: staff.slice(0, 1), time: late, dates, shownDay: dates[2] })));
  await press(row("Mali"));
  expect(free()).toEqual(["00:30–02:001 h 30 minBook "]);
  expect(document.querySelector('ul[aria-label="Mali’s free times"] a')?.getAttribute("href")).toBe("/admin/staff/calendar?date=2026-12-02&staff=staff-Mali&at=00%3A30&new=1");
});

it("offers no booking to somebody who may not book", async () => {
  state.mayBook = false;
  await show();
  await press(row("Mali"));
  expect(free()).toHaveLength(2);
  expect(document.querySelector("a")).toBeNull();
});
