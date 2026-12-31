import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { resortTodayIso } from "convex/shared/time";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { AdminTodayView } from "@/components/admin/AdminTodayView";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { IcalSourcesDialog } from "@/components/admin/IcalSourcesDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { addDaysIso } from "@/lib/booking/dates";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import "@/app.css";

// What staff see of other booking sites: Today's rows, or with `?view=links` the Calendar links dialog of a villa
// with Airbnb (one odd entry), Booking.com (can't be read), a removed Agoda and the old link; `&empty` a villa with none.
type Today = FunctionReturnType<typeof api.bookings.calendar.siteStays.today>;
const params = new URLSearchParams(location.search);
const now = Date.now(), HOUR = 3_600_000, day = (n: number) => addDaysIso(resortTodayIso(now), n);
const id = <T extends string>(value: string) => value as Id<T & never>;
const propertyId = id<"properties">("villa-1");
const calls: { name: string; args: unknown }[] = [];
Object.assign(window, { siteCalls: calls });

const stay = (key: string, site: string, start: number, end: number, villa = "Sea Fern Villa") => ({ id: id<"icalStays">(key), site, start: day(start), end: day(end), villa });
const link = "https://www.airbnb.com/hosting/reservations/details/HMSAMPLE01";
const today = {
  clashes: [
    { ...stay("s1", "airbnb", 5, 9), link, others: [{ key: "b1", kind: "booking", bookingId: id<"bookings">("b1"), name: "Mina Solberg", pending: false, start: day(7), end: day(12) }] },
    { ...stay("s2", "booking_com", 20, 23, "Tideglass Pool Residence"), others: [{ key: "k1", kind: "block", name: "Pool repair", start: day(19), end: day(22) }] },
  ],
  left: [
    { ...stay("l0", "booking_com", -1, 3), sourceId: "booking", propertyId, keeps: "tonight" },
    ...[1, 2, 3, 4].map((n) => ({ ...stay(`l${n}`, "agoda", n * 10, n * 10 + 3), sourceId: "agoda", propertyId, keeps: "waits" })),
    { ...stay("l5", "expedia", 15, 18, "Tideglass Pool Residence"), sourceId: "expedia", propertyId, keeps: "all" },
  ],
  silent: [{ id: id<"icalSources">("booking"), site: "booking_com", propertyId, villa: "Tideglass Pool Residence", since: now - 30 * HOUR }],
  news: [
    { ...stay("n1", "airbnb", 14, 18), link, what: "new" },
    { ...stay("n2", "booking_com", 30, 33), what: "moved", was: { start: day(28), end: day(31) }, guestName: "Theo Marsh" },
    { ...stay("n3", "airbnb", 40, 44, "Tideglass Pool Residence"), what: "cancelled" },
    { ...stay("n4", "expedia", 50, 52), what: "new" },
    { ...stay("n5", "trip_com", 60, 61), what: "new" },
  ],
} as unknown as Today;
// `?asked`: guests staff added to another site's stay, which that site dropped or moved since.
const asked = (!params.has("asked") ? [] : [
  { bookingId: id<"bookings">("g1"), revision: 3, name: "Nora Sample", site: "airbnb", villa: "Sea Fern Villa", villaId: propertyId, start: day(5), end: day(8), ask: "gone", open: false, link },
  { bookingId: id<"bookings">("g2"), revision: 1, name: "Ivo Sample", site: "booking_com", villa: "Tideglass Pool Residence", villaId: propertyId, start: day(12), end: day(15), ask: "moved", open: false, to: { start: day(13), end: day(16) }, becomes: { start: day(13), end: day(16) } },
]) as unknown as Today["asked"];

const source = (key: string, platform: string, extra: object) => ({ _id: id<"icalSources">(key), _creationTime: now, propertyId, platform, linkKey: platform, icalUrl: `https://calendar.example.test/${key}.ics`, ...extra });
let sources: ReturnType<typeof source>[] = params.has("empty") ? [] : [
  source("airbnb", "airbnb", { lastSyncedAt: now - HOUR / 4, skipped: [{ title: "Reserved", date: day(30), why: "bad_dates" }] }),
  source("booking", "booking_com", { lastSyncedAt: now - 30 * HOUR, lastSyncError: "The link opens a web page, not a calendar. Copy the calendar link again." }),
  source("agoda", "agoda", { removedAt: now - HOUR, closedNights: 6 }),
];
const write = <T,>(name: string, change: (args: Record<string, unknown>) => T) => (args: unknown) => {
  calls.push({ name, args });
  const result = change(args as Record<string, unknown>);
  notifyFixtureStore();
  return result;
};
const drop = (list: { id: string }[]) => (args: Record<string, unknown>) => {
  for (const key of (args.stayIds ?? [args.stayId]) as string[]) list.splice(list.findIndex((item) => item.id === key), 1);
  return null;
};

registerFixtureFunctions({
  queries: {
    "bookings/admin:listForAdmin": () => ({ complete: true, properties: [], blocks: [], dateBlocks: [], bookings: [] }),
    "services/admin:listSchedule": () => ({ appointments: [], services: [], staff: [], shifts: [], blocks: [] }),
    "pos/customerFollowUps:chaseDueCount": () => ({ count: 0, more: false }),
    "bookings/calendar/siteStays:today": () => ({ clashes: [...today.clashes], left: [...today.left], silent: today.silent, news: [...today.news], asked: [...asked] }),
    "bookings/calendar/ical:listSources": () => [...sources],
    "bookings/calendar/ical:getExportToken": () => "sample-token",
    "bookings/calendar/ical:linkReads": () => params.has("empty") ? [] : [{ key: "", readAt: now - HOUR }, { key: "airbnb", readAt: now - HOUR / 2 }],
  },
  mutations: {
    "bookings/calendar/siteStays:allowOverlap": write("allowOverlap", drop(today.clashes)),
    "bookings/calendar/siteStays:openStays": write("openStays", drop(today.left)),
    "bookings/calendar/siteStays:guestStays": write("guestStays", drop(today.left)),
    "bookings/calendar/siteStays:seen": write("seen", drop(today.news)),
    "bookings/calendar/siteStays:setName": write("setName", ({ stayId, name }) => { Object.assign(today.news.find((item) => item.id === stayId)!, { guestName: name }); return null; }),
    "bookings/calendar/siteGuests:answer": write("answer", ({ bookingId }) => { asked.splice(asked.findIndex((one) => one.bookingId === bookingId), 1); return null; }),
    "bookings/calendar/siteStays:openRemoved": write("openRemoved", ({ sourceId }) => { sources = sources.filter((one) => one._id !== sourceId); return null; }),
    "bookings/calendar/ical:addSource": write("addSource", ({ platform, icalUrl, linkKey }) => {
      sources = [...sources.filter((one) => one.platform !== platform), source(String(platform), String(platform), { icalUrl, linkKey, lastSyncedAt: Date.now() })];
      return platform;
    }),
  },
  actions: { "bookings/calendar/ical:syncSource": write("syncSource", () => ({ ok: true, blockedNights: 12, conflicts: 0 })) },
});

const access: StaffAccessView = {
  email: "desk@example.test", role: "manager", pendingInvitation: null, companyScope: true, branches: [], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: { checkout: true, approve: true, operations: true, manageTeam: false, settings: false, bookings: true, services: true, customers: true, orders: true, chats: true, properties: true, roster: true, reports: true, marketing: false },
};

function Links() {
  const [open, setOpen] = useState(true);
  return <IcalSourcesDialog open={open} onClose={() => setOpen(false)} properties={[{ _id: propertyId, name: "Sea Fern Villa" }]} />;
}

createRoot(document.getElementById("root")!).render(
  <StaffAccessProvider access={access}>
    <ConfirmProvider>
      <main className="min-h-dvh bg-background text-foreground">{params.get("view") === "links" ? <Links /> : <AdminTodayView />}</main>
    </ConfirmProvider>
  </StaffAccessProvider>,
);
