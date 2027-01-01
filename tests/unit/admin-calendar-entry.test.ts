// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commerceIntl, withCommerceMessages } from "../support/commerce-intl";
import { AdminBookingsView } from "@/components/admin/AdminBookingsView";
import { AdminStaffBookingsView } from "@/components/admin/AdminStaffBookingsView";
import type { NewBookingDialog } from "@/components/admin/NewBookingDialog";

type CalendarProps = {
  resources?: { id: string }[];
  events?: { id: string; title?: string }[];
  canSelectSlot?: (slot: { start: Date }) => boolean;
  onSelectSlot: (slot: { start: Date; end: Date; allDay: boolean; resourceId?: string }) => void;
  onSlotClick: (slot: { date: Date; view: string; allDay: boolean; resourceId?: string }) => void;
};
const observed = vi.hoisted(() => ({
  calendar: null as CalendarProps | null, branch: undefined as string | undefined, draft: null as ComponentProps<typeof NewBookingDialog>["prefill"] | null,
  /** This account's saved staff calendar layout (settings/calendarPreferences:get), and every write and next-appointment lookup. */
  /** What the bar on the hotel calendar was started with; its code is a file of its own. */
  hand: null as Record<string, unknown> | null,
  prefs: null as Record<string, unknown> | null, writes: [] as unknown[], lookups: [] as Record<string, unknown>[],
}));
vi.mock("@clerk/tanstack-react-start", () => ({ useAuth: () => ({ userId: "user_test" }) }));
const villa = { _id: "p1", name: "Garden Villa", slug: "garden-villa", status: "active", pricePerNight: 400000, currency: "THB", maxGuests: 4 };
const villas = [villa, { ...villa, _id: "p2", name: "Pool Villa", slug: "pool-villa" }];
const appointmentStart = Date.parse("2026-11-10T10:00:00+07:00");
const schedule = {
  staff: [{ _id: "staff-1", name: "Niran", status: "active" }, { _id: "staff-2", name: "Mali", status: "active" }],
  services: [{ _id: "service-1", name: "Massage", status: "active" }],
  appointments: [{
    _id: "appointment-1", staffId: "staff-2", serviceId: "service-1", guestName: "Maya",
    start: appointmentStart, end: appointmentStart + 3600000, blockedUntil: appointmentStart + 3600000, status: "booked",
  }],
  shifts: [],
  blocks: [],
};
// The page asks the team and the services on their own.
const days = { ...schedule, staff: [], services: [] };
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({ branches: [{ id: "samui", key: "koh-samui" }, { id: "phuket", key: "phuket" }], current: observed.branch ? { id: observed.branch } : null }),
}));
vi.mock("@/components/admin/AppointmentSheet", () => ({ AppointmentSheet: (props: { appointment: { _id: string } | null }) => props.appointment ? createElement("span", null, `Sheet ${props.appointment._id}`) : null }));
const nav = vi.hoisted(() => ({ search: "", path: "/admin/staff/calendar", replace: vi.fn() }));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: nav.replace, latestLocation: () => ({ pathname: nav.path, search: nav.search }) }),
  useSearchParams: () => new URLSearchParams(nav.search),
  usePageSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => nav.path,
  usePagePathname: () => nav.path,
}));
vi.mock("convex/react", () => ({
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: () => (args: unknown) => { observed.writes.push(args); return Promise.resolve(null); },
  useConvex: () => ({ prewarmQuery: () => {}, query: async (_ref: unknown, args: Record<string, unknown>) => { observed.lookups.push(args); return null; } }),
  // Today strip guest-profile links (Customers Phase 2): no linked guests in this fixture.
  useQueries: () => ({}),
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref);
    if (name.endsWith(":listCalendarProperties") && args !== "skip") return villas;
    if (name.endsWith(":resolveCalendarAppointment") && args !== "skip") {
      const appointment = schedule.appointments.find((item) => item._id === (args as { appointmentId: string }).appointmentId);
      return appointment ? { id: appointment._id, staffId: appointment.staffId, start: appointment.start } : null;
    }
    if (name.endsWith(":listSchedule")) return days;
    if (name.endsWith("services/admin:listStaff")) return schedule.staff;
    if (name.endsWith("services/admin:listServices")) return schedule.services;
    if (name === "settings/calendarPreferences:get") return observed.prefs;
    if (name.endsWith(":listForAdmin")) return { properties: villas, bookings: [], dateBlocks: [], blocks: [], complete: true };
    return undefined;
  },
}));
vi.mock("@/components/reui/event-calendar/event-calendar", () => ({
  EventCalendar: (props: CalendarProps) => { observed.calendar = props; return null; },
  useEventCalendarNavigation: () => ({ navigateToDate: vi.fn() }),
}));
vi.mock("@/components/admin/BookingSheet", () => ({
  BookingSheet: ({ bookingId, onClose }: { bookingId: string | null; onClose: () => void }) => (bookingId ? createElement("button", { "data-testid": "booking-sheet", "data-booking": bookingId, onClick: onClose }) : null),
}));
vi.mock("@/components/admin/IcalSourcesDialog", () => ({
  IcalSourcesDialog: ({ open, onClose }: { open: boolean; onClose: () => void }) => (open ? createElement("button", { "data-testid": "ota-calendars", onClick: onClose }, "Calendar links open") : null),
}));
vi.mock("@/components/admin/OtaRatesDialog", () => ({ OtaRatesDialog: () => null }));
vi.mock("@/components/admin/NewBookingDialog", () => ({
  NewBookingDialog: (props: ComponentProps<typeof NewBookingDialog>) => { observed.draft = props.prefill; return createElement("span", null, "Booking form opened"); },
}));
vi.mock("@/components/admin/in-hand/stay-chunk", () => ({
  StayHand: ({ start }: { start: Record<string, unknown> }) => { observed.hand = start; return createElement("span", null, "Bar opened"); },
  MoveStayHand: () => null, MoreNight: () => null,
}));
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T14:32:00+07:00"));
  observed.calendar = null; observed.branch = undefined; observed.draft = null; observed.hand = null; nav.search = ""; nav.path = "/admin/staff/calendar";
  observed.prefs = null; observed.writes = []; observed.lookups = [];
  window.localStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  withCommerceMessages(root);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("holds a one-night stay from the clicked villa/date cell in the bar, without creating anything", async () => {
  await act(async () => root.render(createElement(AdminBookingsView)));
  await act(async () => observed.calendar!.onSlotClick({ date: new Date("2026-11-17T00:00:00"), view: "resource", allDay: true, resourceId: "p1" }));
  await act(async () => { await vi.waitFor(() => expect(observed.hand).toMatchObject({ kind: "new", at: { from: "2026-11-17", villaId: "p1" }, stay: { nights: 1 } })); });
  expect(observed.draft).toBeNull();
  expect(observed.writes).toEqual([]);
});

it("allows a future drag and preserves its villa and exclusive end date", async () => {
  await act(async () => root.render(createElement(AdminBookingsView)));
  const start = new Date("2026-11-14T00:00:00"), end = new Date("2026-11-17T00:00:00");
  expect(observed.calendar!.canSelectSlot?.({ start }) ?? true).toBe(true);
  await act(async () => observed.calendar!.onSelectSlot({ start, end, allDay: true, resourceId: "p1" }));
  await act(async () => { await vi.waitFor(() => expect(observed.hand).toMatchObject({ kind: "new", at: { from: "2026-11-14", villaId: "p1" }, stay: { nights: 3 } })); });
});

it("refuses past calendar taps and drags while leaving explicit past-stay entry to its form", async () => {
  await act(async () => root.render(createElement(AdminBookingsView)));
  const start = new Date("2026-11-04T00:00:00"), end = new Date("2026-11-07T00:00:00");
  expect(observed.calendar!.canSelectSlot?.({ start })).toBe(false);
  await act(async () => observed.calendar!.onSlotClick({ date: start, view: "resource", allDay: true, resourceId: "p1" }));
  await act(async () => observed.calendar!.onSelectSlot({ start, end, allDay: true, resourceId: "p1" }));
  expect([observed.draft, observed.hand]).toEqual([null, null]);
  expect(document.body.textContent).not.toMatch(/Booking form opened|Bar opened/);
});

it("keeps the resort’s remembered villa filter when switching the working branch", async () => {
  window.localStorage.setItem("admin.hotel.villa:samui", villa._id);
  window.localStorage.setItem("admin.hotel.villa:phuket", "p2");
  observed.branch = "samui";
  await act(async () => root.render(createElement(AdminBookingsView)));
  expect(observed.calendar?.resources?.map((resource) => resource.id)).toEqual(["p1"]);

  observed.branch = "phuket";
  await act(async () => root.render(createElement(AdminBookingsView)));
  expect(observed.calendar?.resources?.map((resource) => resource.id)).toEqual(["p1"]);
});

it("hides staff from the account's layout everywhere, and remembered services only in their branch", async () => {
  observed.prefs = { calendar: "staff", hiddenColumns: ["staff-1"], updatedAt: 1 };
  window.localStorage.setItem("admin.staff.hiddenServices:samui", '["service-1"]');
  observed.branch = "samui";
  const renderStaff = () => act(async () => root.render(createElement(AdminStaffBookingsView, { tab: "calendar" })));
  await renderStaff();
  expect(observed.calendar?.resources?.map((resource) => resource.id)).toEqual(["staff-2"]);
  expect(observed.calendar?.events?.map((event) => event.id)).not.toContain("appointment-1");

  observed.branch = "phuket";
  await renderStaff();
  expect(observed.calendar?.resources?.map((resource) => resource.id)).toEqual(["staff-2"]);
  expect(observed.calendar?.events?.map((event) => event.id)).toContain("appointment-1");
});

it("never imports this browser's old per-device view or hidden staff, and clears them once", async () => {
  window.localStorage.setItem("admin.staff.view", "week");
  window.localStorage.setItem("admin.staff.hiddenStaff", '["staff-2"]');
  window.localStorage.setItem("admin.staff.hiddenStaff:samui", '["staff-2"]');
  window.localStorage.setItem("admin.hotel.view", "agenda");
  await act(async () => root.render(createElement(AdminStaffBookingsView, { tab: "calendar" })));
  expect(observed.calendar?.resources?.map((resource) => resource.id)).toEqual(["staff-1", "staff-2"]);
  expect((observed.calendar as unknown as { view: string }).view).toBe("resource");
  expect(["admin.staff.view", "admin.staff.hiddenStaff", "admin.staff.hiddenStaff:samui", "admin.hotel.view"].map((key) => window.localStorage.getItem(key))).toEqual([null, null, null, null]);
  expect(observed.writes).toEqual([]);
});

it("asks the next-appointment lookup to skip every hidden person, including one not on this day's schedule", async () => {
  observed.prefs = { calendar: "staff", hiddenColumns: ["staff-2", "staff-archived"], updatedAt: 1 };
  await act(async () => root.render(createElement(AdminStaffBookingsView, { tab: "calendar" })));
  const empty = (observed.calendar as unknown as { renderNoEvents: () => ReactElement }).renderNoEvents();
  const host = document.body.appendChild(document.createElement("div"));
  const extra = createRoot(host);
  await act(async () => extra.render(commerceIntl(empty)));
  expect(observed.lookups.at(-1)?.hiddenStaffIds).toEqual(["staff-2", "staff-archived"]);
  await act(async () => extra.unmount());
});

it("D23/F12: a calendar deep link opens that date, shows the linked person and opens the appointment", async () => {
  observed.prefs = { calendar: "staff", hiddenColumns: ["staff-2"], updatedAt: 1 };
  nav.search = "date=2026-11-10&staff=staff-2&appointment=appointment-1";
  await act(async () => root.render(createElement(AdminStaffBookingsView, { tab: "calendar" })));
  expect(observed.calendar?.resources?.map((resource) => resource.id)).toEqual(["staff-1", "staff-2"]);
  expect((observed.calendar as unknown as { date: Date }).date.getTime()).toBe(Date.parse("2026-11-10T00:00:00+07:00"));
  expect(document.body.textContent).toContain("Sheet appointment-1");
});

it("D18: activating an off-shift block explains it and links to that person's roster week", async () => {
  const props = () => observed.calendar as unknown as { onEventClick: (o: { event: { id: string; data: unknown } }) => void };
  await act(async () => root.render(createElement(AdminStaffBookingsView, { tab: "calendar" })));
  const start = Date.parse("2026-11-10T18:00:00+07:00");
  await act(async () => props().onEventClick({ event: { id: "off", data: { kind: "off", staffId: "staff-2", start, end: start + 5 * 3600000 } } }));
  expect(document.body.textContent).toContain("Mali is not working");
  expect(document.body.textContent).toContain("18:00–23:00");
  expect(document.querySelector<HTMLAnchorElement>('a[href="/admin/staff/roster?date=2026-11-10&staff=staff-2"]')?.textContent).toBe("Open roster week");
});

it("opens Calendar links from the setup checklist link and clears the panel on close (N04)", async () => {
  nav.path = "/admin/hotel"; nav.search = "panel=ota-calendars";
  await act(async () => root.render(createElement(AdminBookingsView)));
  const dialog = document.querySelector<HTMLButtonElement>('[data-testid="ota-calendars"]');
  expect(dialog).not.toBeNull();
  await act(async () => dialog!.click());
  expect(nav.replace).toHaveBeenCalledWith("/admin/hotel", { scroll: false, ignoreBlocker: true });
  nav.search = "panel=bogus";
  await act(async () => root.render(createElement(AdminBookingsView)));
  expect(document.querySelector('[data-testid="ota-calendars"]')).toBeNull();
  nav.search = "";
});

it("opens a stay from an admin Search link and clears the link on close (D03)", async () => {
  nav.path = "/admin/hotel"; nav.search = "booking=k57booking0000000000000000000001";
  nav.replace.mockClear();
  await act(async () => root.render(createElement(AdminBookingsView)));
  const sheet = document.querySelector<HTMLButtonElement>('[data-testid="booking-sheet"]');
  expect(sheet?.dataset.booking).toBe("k57booking0000000000000000000001");
  await act(async () => sheet!.click());
  expect(nav.replace).toHaveBeenCalledWith("/admin/hotel", { scroll: false, ignoreBlocker: true, onlyWhileOn: "/admin/hotel" });
  nav.search = "booking=not%20an%20id";
  await act(async () => root.render(createElement(AdminBookingsView)));
  expect(document.querySelector('[data-testid="booking-sheet"]')).toBeNull();
  nav.search = "";
});

it("shows two massages under one phone number as one party, however the number was typed", async () => {
  const [appointment] = schedule.appointments, before = days.appointments;
  days.appointments = ["+66812345678", "+66 (0)81 234 5678"].map((guestPhone, i) => ({ ...appointment, _id: `appointment-${i + 1}`, guestPhone }));
  try {
    await act(async () => root.render(createElement(AdminStaffBookingsView, { tab: "calendar" })));
    const titles = () => observed.calendar?.events?.filter(({ id }) => id.startsWith("appointment-")).map(({ title }) => title);
    // The rules of every country's numbers are fetched once such a number is on the calendar.
    await vi.waitFor(async () => { await act(async () => {}); expect(titles()?.[0]).toMatch(/1 of 2/); });
    expect(titles()?.[1]).toMatch(/2 of 2/);
  } finally {
    days.appointments = before;
  }
});

it("shows only open appointments starting on the linked resort day despite saved filters", async () => {
  nav.search = "date=2026-11-10&scope=open";
  observed.prefs = { calendar: "staff", hiddenColumns: ["staff-2"], updatedAt: 1 };
  window.localStorage.setItem("admin.staff.hiddenServices", '["service-1"]');
  window.localStorage.setItem("admin.staff.hiddenStatuses", '["booked"]');
  const appointment = schedule.appointments[0];
  const midnight = Date.parse("2026-11-10T00:00:00+07:00");
  schedule.appointments.push(
    { ...appointment, _id: "appointment-finished", status: "completed" },
    { ...appointment, _id: "appointment-yesterday", start: midnight - 60_000, end: midnight + 60_000 },
    { ...appointment, _id: "appointment-tomorrow", start: midnight + 86_400_000 },
  );
  try {
    await act(async () => root.render(createElement(AdminStaffBookingsView, { tab: "calendar" })));
    const ids = () => observed.calendar?.events?.map(({ id }) => id).filter((id) => id.startsWith("appointment-"));
    expect(ids()).toEqual(["appointment-1"]);
    const exit = [...document.querySelectorAll("button")].find((button) => button.textContent === "Show full calendar")!;
    await act(async () => exit.click());
    expect(ids()).toEqual([]);
    // The scoped view shows everyone without changing the saved layout.
    expect(observed.writes).toEqual([]);
  } finally {
    schedule.appointments.splice(1);
  }
});
