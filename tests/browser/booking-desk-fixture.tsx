import { bahtToSatang } from "convex/shared/money";
type AdminBooking = import("convex/server").FunctionReturnType<typeof import("convex/_generated/api").api.bookings.admin.listForAdmin>["bookings"][number];
import type { Doc, Id } from "convex/_generated/dataModel";
import type { HeardFrom } from "convex/shared/heardFrom";
import type { BookedThrough } from "convex/shared/bookedThrough";
import type { MarketingAttribution } from "convex/shared/marketingAttribution";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { IntlProvider } from "use-intl";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { StartAdminHotelRoute } from "@/start-app/admin/StartAdminHotelRoute";
import { AdminBranchProvider } from "@/components/admin/branch/branch-context";
import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { AdminBookingsView } from "@/components/admin/AdminBookingsView";
import { AdminStaffBookingsView } from "@/components/admin/AdminStaffBookingsView";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { UnsavedChangesBlocker } from "@/hooks/use-unsaved-guard";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { AdminTabBar } from "@/components/admin/AdminNav";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { OrderId } from "@/components/checkout/types";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { createFixtureBackend } from "./checkout-transport";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { addDaysIso, nightsBetweenIso } from "@/lib/booking/dates";
import { DAY_MS, resortDateTime, resortMidnight, resortTime24, resortTodayIso } from "convex/shared/time";
import { bedSteps } from "convex/shared/beds";
import { blocksTime } from "convex/shared/schedule";
import { visitOwed, visitUnmarked } from "convex/shared/visitOwed";
import en from "../../messages/en.json";
import commerceEn from "../../messages/commerce/en.json";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import { guestRegister } from "./guest-register-fixture";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import { spaDeskBackend, type SpaDesk } from "./spa-desk-backend";
import { stayDeskBackend } from "./stay-desk-backend";
import "@/app.css";

/*
 * The front desk on fixture data: the hotel calendar with today's stays, the staff calendar with
 * staff, services and open times, and checkout behind them, so whole desk journeys can be counted
 * ("book spa for a staying guest", "guest leaves"). Specs fix the clock (page.clock.setFixedTime)
 * and the time zone (Asia/Bangkok) before loading. Query parameters:
 *   resort              the manager works at the resort, so receipts of a stay offer its check-out
 *   view=hotel|staff   the hotel calendar (default) or the staff calendar
 *   theme=dark         dark app theme
 *   otherSites         an Airbnb stay from its calendar, in the Garden Villa five days from now
 *
 * Today's stays: Anna Schmidt leaves (฿26,000 due, an unpaid Hot stone 60 on her stay), Maya Lin
 * and Ken Tanaka arrive, Lena Fischer is in house and paid. Ken has a Thai massage 60 that started
 * ten minutes ago. Checkout runs on the in-memory checkout backend, which knows Anna's stay and
 * her Hot stone appointment by the same ids.
 *
 * window.desk.calls lists every write the screens sent, with its arguments.
 *
 * scenario= opens straight on one state, for the owner's previews ("Heard from", desk source):
 *   new-booking-heard-from  New booking with a guest typed and "Phone" picked
 *   stay-heard-from         Ken Tanaka's phone booking: Source with the Heard from chips, nothing picked
 *   stay-heard-from-set     Maya Lin's desk booking: Source reads "Heard from LINE" with Change
 *   cancel                  Maya paid part cash, part card and has two massages; Noah Weber never came; Ken's massage is paid with a package
 *   stay-tracked-link       Lena Fischer's web booking from a tracked link: the link and Campaign results, no chips
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const view = params.get("view") ?? "hotel";
const scenario = params.get("scenario");
let heldVilla = params.get("holdVilla");
window.addEventListener("fixture-release-villa", () => {
  heldVilla = null;
  notifyFixtureStore();
});
// ?account= signs in as someone else on this browser (the calendar layout is per account).
const EMAIL = params.get("account") ?? "ploy@auraliscove.co";
const now = Date.now();
const today = resortTodayIso(Date.now());
const day = (n: number) => addDaysIso(today, n);
const at = (date: string, time: string) => resortDateTime(date, time);
const fid = <T extends string>(prefix: string, n: number) => `fx${prefix}${String(n).padStart(6, "0")}` as Id<T & never>;

const directResortLink = params.has("directResortLink");
const access: StaffAccessView = {
  email: EMAIL, role: "manager", pendingInvitation: null, companyScope: false, branches: directResortLink ? [
    { id: "phuket" as Id<"branches">, key: "phuket", slug: "phuket", name: "Phuket", state: "active" },
    ...params.has("denyResort") ? [] : [{ id: "resort" as Id<"branches">, key: RESORT_BRANCH_KEY, slug: RESORT_BRANCH_KEY, name: "Koh Samui", state: "active" as const }],
  ] : params.has("resort") ? [{ id: "resort" as Id<"branches">, key: RESORT_BRANCH_KEY, slug: RESORT_BRANCH_KEY, name: "Koh Samui", state: "active" }] : [], marketingInvitation: null, marketingRole: null,
  cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: params.get("approve") !== "no", operations: true, manageTeam: false, settings: false, bookings: true, services: true, customers: true,
    orders: true, chats: true, properties: true, roster: true, reports: true, marketing: scenario === "stay-tracked-link",
    // ?frontdesk: a cashier the owner gave "Bookings" and no massages (convex/stayHandRights.test.ts has the server's side).
    ...(params.has("frontdesk") ? { approve: false, operations: false, customers: false, services: false, orders: false, chats: false, properties: false, roster: false, reports: false } : {}),
  },
  // ?company: somebody who sees every branch, and so the guests' own pages.
  ...(params.has("company") ? { companyScope: true } : {}),
  // ?mayNotBook: somebody with their own list, and "book" isn't on it.
  ...(params.has("mayNotBook") ? { ownList: true, customerPermissions: ["note"] } : {}),
};

// ---------- Villas and stays ----------

const villa = (n: number, name: string, pricePerNight: number) => ({
  _id: fid<"properties">("villa", n) as Id<"properties">, slug: name.toLowerCase().replace(/\s+/g, "-"), name, maxGuests: 4,
  status: "active" as const, pricePerNight: bahtToSatang(pricePerNight), currency: "THB", directDiscountPercent: 0,
});
const properties = [villa(1, "Lagoon Pool Villa", 12000), villa(2, "Garden Villa", 8500), villa(3, "Ocean Suite", 4900), villa(4, "Tideglass Pool Residence", 8500)];

type Payment = { _id: string; amount: number; method: string; origin: "manual" | "online"; effectiveAt: number };
type Stay = {
  _id: Id<"bookings">; propertyId: Id<"properties">; guestName: string; guestPhone: string; guestEmail?: string;
  checkIn: string; checkOut: string; guests: number; total: number; status: "pending" | "confirmed" | "cancelled" | "completed";
  confirmationCode: string; revision: number; payments: Payment[]; source: "admin" | "web";
  heardFrom?: HeardFrom; bookedThrough?: BookedThrough; agentName?: string; paidOn?: string; attribution?: MarketingAttribution; heldUntil?: number; custom?: { total: number; reason: string }; stayStatus?: "checked_in" | "checked_out"; stillComingOn?: string;
};
const stay = (n: number, fields: Omit<Stay, "_id" | "revision" | "payments" | "source"> & { paid?: Payment[] }): Stay => ({
  _id: directResortLink && n === 1 ? "fxbkg000000000000000000000000001" as Id<"bookings"> : fid<"bookings">("bkg", n),
  revision: 1, source: "web", payments: fields.paid ?? [], ...fields,
});
const deposit = (id: string, amount: number, method: string, daysAgo: number): Payment => ({ _id: id, amount: bahtToSatang(amount), method, origin: method === "stripe" ? "online" : "manual", effectiveAt: now - daysAgo * DAY_MS });
let otherSite = { id: "fxsite000001", site: "airbnb", start: day(5), end: day(8), title: "Reserved", link: "https://www.airbnb.com/hosting/reservations/details/HMSAMPLE01", left: false, opened: false, joins: params.has("siteJoins"), guestName: undefined as string | undefined };
/** The guests staff gave the other site's stay (`?siteGuest`: one from the start): each has some of its nights. */
const siteGuests = () => desk.stays.filter((s) => s.paidOn && s.status !== "cancelled");
const siteNightsLeft = () => [5, 6, 7].filter((n) => !siteGuests().some((s) => s.checkIn <= day(n) && day(n) < s.checkOut));
const desk = {
  stays: [
    // Same ids as the checkout fixture backend: Anna's stay and its Hot stone appointment.
    // ?layout: a long guest name beside the stay's balance in the hotel list (agenda).
    stay(1, { propertyId: properties[0]._id, guestName: layoutMode ? LONG.name : "Anna Schmidt", guestPhone: "+49 151 2345 6789", guestEmail: "anna@example.com", checkIn: day(-3), checkOut: today, guests: 2, total: 3600000, status: "confirmed", stayStatus: "checked_in", confirmationCode: "CONF-2026-A1B2C3", paid: [deposit("pay-anna", 10000, "stripe", 20)] }),
    stay(3, { propertyId: properties[1]._id, guestName: "Maya Lin", guestPhone: "+66 81 234 5678", guestEmail: "maya@example.com", checkIn: today, checkOut: day(3), guests: 2, total: 2550000, status: "confirmed", confirmationCode: "CONF-2026-MAYA", paid: [deposit("pay-maya", 17000, "card", 10)] }),
    stay(4, { propertyId: properties[2]._id, guestName: "Ken Tanaka", guestPhone: "+81 90 1111 2222", checkIn: today, checkOut: day(2), guests: 1, total: 980000, status: "confirmed", confirmationCode: "CONF-2026-KEN" }),
    stay(5, { propertyId: properties[3]._id, guestName: "Lena Fischer", guestPhone: "+49 170 555 0101", guestEmail: "lena@example.com", checkIn: day(-1), checkOut: day(2), guests: 3, total: 2550000, status: "confirmed", stayStatus: "checked_in", confirmationCode: "CONF-2026-LENA", paid: [deposit("pay-lena", 25500, "transfer", 5)] }),
    stay(6, { propertyId: properties[2]._id, guestName: "Somchai Prasert", guestPhone: "+66 81 555 0101", checkIn: day(4), checkOut: day(6), guests: 2, total: 980000, status: "pending", confirmationCode: "CONF-2026-SOM" }),
  ],
  appointments: [] as Doc<"appointments">[],
  calls: [] as { name: string; args: unknown }[],
  stayReads: 0,
};

// Desk-source previews: a phone booking with no answer yet, a desk booking told "LINE", and a web
// booking that came through the Instagram bio link (its campaign's results are one tap away).
if (scenario) {
  const [, maya, ken, lena] = desk.stays;
  Object.assign(ken, { source: "admin" });
  Object.assign(maya, { source: "admin", heardFrom: "line" });
  const link = { linkId: "fxlinkigbio" as Id<"marketingLinks">, campaignId: "fxcampsongkran" as Id<"marketingCampaigns">, slug: "ig-bio", campaignName: "Songkran 2027", source: "instagram", medium: "social", entry: "link" as const, placement: "Instagram bio", touchedAt: now - 6 * DAY_MS };
  lena.attribution = { model: "last_touch_30d@1", evidence: "tracked", last: link, first: link, capturedAt: now - 5 * DAY_MS };
}

if (scenario === "cancel") {
  desk.stays[1].payments = [deposit("pay-maya-cash", 10000, "cash", 10), deposit("pay-maya-card", 7000, "card", 3)];
  desk.stays.push(stay(7, { propertyId: properties[0]._id, guestName: "Noah Weber", guestPhone: "+49 160 555 0102", checkIn: day(-1), checkOut: day(3), guests: 2, total: 4800000, status: "confirmed", confirmationCode: "CONF-2026-NOAH", paid: [deposit("pay-noah", 12000, "transfer", 8)] }));
}

if (params.has("siteGuest")) desk.stays.push({ ...stay(50, { propertyId: properties[1]._id, guestName: "Nora Sample", guestPhone: "", checkIn: day(5), checkOut: day(8), guests: 2, total: 0, status: "confirmed", confirmationCode: "CONF-2026-NORA", bookedThrough: "airbnb", paidOn: "airbnb" }), source: "admin" });

// ?nights: villas by nights with everything a night can have: a stay held for a guest who is paying, another site's guest
// and nights it only closed, an owner's block, and (?lastYear) stays a year ago. ?villas=40 fills a long list.
if (params.has("nights")) desk.stays.push(
  stay(20, { propertyId: properties[0]._id, guestName: "Emma Wilson", guestPhone: "+44 20 5555 0120", checkIn: today, checkOut: day(1), guests: 2, total: 1200000, status: "confirmed", confirmationCode: "CONF-2026-EMMA", paid: [deposit("pay-emma", 12000, "card", 4)] }),
  stay(21, { propertyId: properties[0]._id, guestName: "Chen Wei", guestPhone: "+65 5555 0121", checkIn: day(8), checkOut: day(11), guests: 2, total: 3600000, status: "confirmed", confirmationCode: "CONF-2026-CHEN", paid: [deposit("pay-chen", 18000, "transfer", 2)] }),
  stay(22, { propertyId: properties[0]._id, guestName: "Priya Nair", guestPhone: "+91 55555 00122", checkIn: day(11), checkOut: day(19), guests: 4, total: 9600000, status: "pending", heldUntil: now + 43 * 60_000, confirmationCode: "CONF-2026-PRIYA" }),
  stay(23, { propertyId: properties[2]._id, guestName: "Hugo Martin", guestPhone: "+33 5 55 55 01 23", checkIn: day(4), checkOut: day(7), guests: 2, total: 1470000, status: "cancelled", confirmationCode: "CONF-2026-HUGO" }),
);
for (let n = properties.length + 1; n <= Number(params.get("villas") ?? 0); n++) {
  properties.push(villa(n, `Hillside Villa ${n}`, 6000));
  desk.stays.push(stay(100 + n, { propertyId: properties[n - 1]._id, guestName: `Guest ${n}`, guestPhone: `+66 81 555 ${2000 + n}`, checkIn: day(n % 9), checkOut: day((n % 9) + 1 + (n % 4)), guests: 2, total: 1200000, status: "confirmed", confirmationCode: `CONF-2026-V${n}` }));
}
let nightBlocks = params.has("nights") ? [{ _id: fid<"dateBlocks">("block", 1) as Id<"dateBlocks">, propertyId: properties[2]._id, start: day(8), end: day(10), reason: "New pool pump" }] : [];
const closedNights = params.has("nights") ? [10, 11].map((n) => ({ propertyId: properties[1]._id, date: day(n), source: "airbnb", stay: "fxsite000002", closed: true as const })) : [];

/** The nights of the stays by the server's rule; `?holdStays` keeps the answer back, `?extrasToSell` has two extras. */
let staysHeld = params.has("holdStays"), stayAnswersLost = false, stayHeld: (() => void)[] | null = null;
const nights = stayDeskBackend<Stay>({
  stays: () => desk.stays, put: (stays) => { desk.stays = stays; }, villas: properties, waits: () => staysHeld,
  blocked: () => [
    ...nightBlocks.map((one) => ({ propertyId: one.propertyId, from: one.start, to: one.end })),
    ...[...closedNights, ...!params.has("otherSites") || otherSite.opened ? [] : siteNightsLeft().map((n) => ({ propertyId: properties[1]._id, date: day(n) }))].map((one) => ({ propertyId: one.propertyId, from: one.date, to: addDaysIso(one.date, 1) })),
  ],
});
/** As the server: saved, and then the answer is on its way. */
async function answered<T>(result: T): Promise<T> {
  if (stayAnswersLost) throw new Error("The connection dropped. Try again.");
  if (stayHeld) {
    notifyFixtureStore();
    await new Promise<void>((resolve) => stayHeld!.push(resolve));
  }
  return result;
}
const createdBy = new Map<string, { id: Id<"bookings">; what: string }>();
/** Every different question the villa check was asked. */
const villaQuestions: string[] = [];
const forSale = params.has("extrasToSell") ? [
  { name: "Breakfast", price: 35000, chargeUnit: "per_guest_per_morning", limit: { kind: "none" } }, { name: "Late check-out", price: 90000, chargeUnit: "per_stay", limit: { kind: "per_stay", max: 1 } },
].map((one, n) => ({ _id: `fxextra00000${n}`, _creationTime: 0, description: "", currency: "THB", noticeHours: 0, propertyScope: "all", propertyIds: [], requiresConfirmation: false, status: "active", revision: 1, createdAt: 0, updatedAt: 0, questions: [], ...one })) : [];
const extrasForSale = { items: forSale, properties: [] };

const paidOf = (s: Stay) => s.payments.reduce((sum, p) => sum + p.amount, 0);
const money = (s: Stay) => {
  const net = paidOf(s);
  const owed = s.total - net;
  return {
    total: s.total, currency: "THB", gross: net, refunded: 0, net, owed: Math.max(0, owed), credit: Math.max(0, -owed),
    refundable: s.status === "cancelled" ? net : Math.max(0, -owed), refundContext: s.status === "cancelled" ? ("cancellation" as const) : ("credit" as const), legacyRefund: false,
  };
};
const paymentStatus = (s: Stay) => (paidOf(s) >= s.total ? "paid" : "pending") as AdminBooking["paymentStatus"];
const todayRange = { start: resortMidnight(today), end: resortMidnight(today) + DAY_MS };
const spaRows = (s: Stay) => desk.appointments.filter((a) => a.bookingId === s._id && visitOwed(a, todayRange));
const sumOf = (rows: readonly { price: number }[]) => rows.reduce((sum, a) => sum + a.price, 0);
const spaDue = (s: Stay) => sumOf(spaRows(s));
const toAdmin = (s: Stay): AdminBooking => ({
  _id: s._id, propertyId: s.propertyId, guestName: s.guestName, guestPhone: s.guestPhone, guestEmail: s.guestEmail,
  checkIn: s.checkIn, checkOut: s.checkOut, guests: s.guests, nights: nightsBetweenIso(s.checkIn, s.checkOut), total: s.total, owed: money(s).owed, villaDue: money(s).owed, spaDue: spaDue(s), extrasDue: 0, extrasApart: 0, spaApart: 0, heldUntil: s.heldUntil ?? null, payingUntil: s.heldUntil ?? null,
  promotion: undefined, currency: "THB", status: s.status, paymentStatus: paymentStatus(s), paymentMethod: undefined,
  amountPaid: paidOf(s), amountRefunded: 0, source: s.source, chatSessionId: undefined,
  confirmationCode: s.confirmationCode, createdAt: now - 30 * DAY_MS, revision: s.revision,
  stayStatus: s.stayStatus, stillComingOn: s.stillComingOn, ...(s.paidOn ? { paidOn: s.paidOn as AdminBooking["paidOn"] } : {}),
});
const find = (id: string) => desk.stays.find((s) => s._id === id);
const detail = (s: Stay) => ({
  ...toAdmin(s), extras: [], dueComplete: true, spaComplete: true, spaBooked: sumOf(spaRows(s).filter((a) => a.status === "booked")),
  stillBooked: spaRows(s).filter((a) => a.status === "booked").map((a) => ({ _id: a._id, serviceName: a.serviceNameSnapshot ?? "Spa", start: a.start, due: a.price, counted: true })),
  unmarked: desk.appointments.filter((a) => a.bookingId === s._id && visitUnmarked(a, todayRange.end)).map((a) => ({ _id: a._id, serviceName: a.serviceNameSnapshot ?? "Spa", start: a.start, revision: a.revision ?? 0 })), nightPrices: undefined, redemption: null, marketingAttribution: s.attribution ?? null, heardFrom: s.heardFrom ?? null, bookedThrough: s.bookedThrough ?? null, agentName: s.agentName ?? null,
  propertyName: properties.find((p) => p._id === s.propertyId)!.name, propertyStatus: "active" as const,
  subtotal: s.total, discountAmount: 0, priceOverride: s.custom ?? null, paidAt: s.payments[0]?.effectiveAt, refundedAt: undefined,
  hasStripePayment: s.payments.some((p) => p.method === "stripe"), checkoutLive: false, adminNotes: undefined, accessToken: undefined,
  money: money(s), createdBy: EMAIL, cancelledAt: undefined, cancelledBy: undefined, cancelReason: undefined,
  historical: s.checkIn < today, guestEmailsOff: false, confirmationEmailed: true, notifyByDefault: false,
});
const financials = (s: Stay) => ({
  revision: s.revision, money: money(s), refunds: [], legacyOrders: [], unitemised: 0, hasStripePayment: false, complete: true,
  legacyManual: { cancellable: false, reason: "No legacy payment." },
  payments: s.payments.map((p) => ({
    _id: p._id, amount: p.amount, currency: "THB", origin: p.origin, method: p.method, status: "recorded", effectiveAt: p.effectiveAt,
    recordedAt: p.effectiveAt, recordedBy: EMAIL, refunded: 0, refundable: p.amount, order: null,
    amendBlocker: p.origin === "online" ? "Online payments stay as the provider recorded them." : null, cancelBlocker: p.origin === "online" ? "Online" : null,
  })),
});

// ---------- Staff, services and appointments ----------

const person = (n: number, name: string, role: string, color: string) => ({
  _id: fid<"staff">("staff", n) as Id<"staff">, _creationTime: 0, name, role, color, status: "active" as const, workingHours: [], breaks: [], createdAt: 0, updatedAt: 0,
}) as Doc<"staff">;
const staff = [person(1, "Nok", "Therapist", "#0f766e"), person(2, "Ploy", "Therapist", "#b45309"), person(3, "Mali", "Senior therapist", "#7c3aed"), person(4, "Dao", "Therapist", "#be123c")];
// ?team=9: more therapists than a phone shows side by side.
for (const [i, name] of ["Fern", "Lek", "Bua", "Nid", "Som"].entries()) if (Number(params.get("team") ?? 0) > staff.length) staff.push(person(i + 5, name, "Therapist", ["#0369a1", "#4d7c0f", "#a21caf", "#b91c1c", "#0e7490"][i]));
const team = staff.map((_, i) => i + 1);
const service = (n: number, name: string, category: string, durationMin: number, price: number, staffIds: number[]) => ({
  _id: fid<"services">("svc", n) as Id<"services">, _creationTime: 0, slug: `svc-${n}`, name, category, description: "", durationMin, bufferMin: 15, price: bahtToSatang(price), currency: "THB",
  staffIds: staffIds.map((i) => staff[i - 1]._id), status: "active" as const, createdAt: 0, updatedAt: 0,
}) as Doc<"services">;
const services = [service(1, "Thai massage 60", "Massage", 60, 1200, team.filter((n) => n !== 4)), service(3, "Aroma oil massage 90", "Massage", 90, 1800, [2, 3]), service(5, "Hot stone 60", "Body", 60, 1500, [3, 4]), service(7, "Foot spa 45", "Feet & hands", 45, 600, team)];
// ?layout (layout suite): a long service name and a long guest name on the appointment chips.
if (layoutMode) services[0].name = "Traditional Thai Massage with Warm Herbal Compress 60";
// ?archivedService=1: Hot stone 60 (Anna's booking today) has since been archived.
if (params.has("archivedService")) Object.assign(services[2], { status: "archived" as const });

let codes = 10;
function addAppointment(fields: { _id?: Id<"appointments">; serviceId: Id<"services">; staffId: Id<"staff">; start: number; guestName: string; guestPhone: string; guestEmail?: string; bookingId?: Id<"bookings">; code?: string }) {
  const svc = services.find((s) => s._id === fields.serviceId)!;
  const end = fields.start + svc.durationMin * 60_000;
  const appointment = {
    _id: fields._id ?? (fid("appt", ++codes) as Id<"appointments">), _creationTime: now, serviceId: svc._id, staffId: fields.staffId,
    serviceNameSnapshot: svc.name, staffNameSnapshot: staff.find((p) => p._id === fields.staffId)?.name, start: fields.start, end,
    blockedUntil: end + svc.bufferMin * 60_000, guestName: fields.guestName, guestPhone: fields.guestPhone, guestEmail: fields.guestEmail,
    bookingId: fields.bookingId, source: "admin", status: "booked", paymentStatus: "unpaid", price: svc.price, currency: "THB",
    confirmationCode: fields.code ?? `SVC-${String(++codes).padStart(4, "0")}`, revision: 1, createdAt: now, updatedAt: now,
  } as unknown as Doc<"appointments">;
  desk.appointments.push(appointment);
  return appointment;
}
addAppointment({ _id: fid("appt", 1) as Id<"appointments">, serviceId: services[2]._id, staffId: staff[2]._id, start: at(today, "16:00"), guestName: "Anna Schmidt", guestPhone: "+49 151 2345 6789", guestEmail: "anna@example.com", bookingId: desk.stays[0]._id, code: "SVC-0001" });
addAppointment({ serviceId: services[0]._id, staffId: staff[0]._id, start: now - 10 * 60_000, guestName: layoutMode ? LONG.name : "Ken Tanaka", guestPhone: "+81 90 1111 2222", bookingId: desk.stays[2]._id, code: "SVC-0007" });

if (scenario === "cancel") {
  // Ken's massage is paid with a session of his package.
  desk.appointments.at(-1)!.coverage = { grantId: fid("grant", 1) as Id<"sessionGrants">, useId: fid("use", 1) as Id<"sessionUses"> };
  addAppointment({ serviceId: services[1]._id, staffId: staff[1]._id, start: at(day(1), "15:00"), guestName: "Maya Lin", guestPhone: "+66 81 234 5678", bookingId: desk.stays[1]._id, code: "SVC-0021" });
  addAppointment({ serviceId: services[0]._id, staffId: staff[2]._id, start: at(day(2), "11:00"), guestName: "Maya Lin", guestPhone: "+66 81 234 5678", bookingId: desk.stays[1]._id, code: "SVC-0022" });
}

// ?sick: Nok is off today over two bookings; Ken's massage has begun, so she is with him.
if (params.has("sick")) {
  desk.appointments.at(-1)!.status = "in_service";
  for (const [time, name] of [["12:00", "Ines Calder"], ["16:00", "Kaia Brook"]]) addAppointment({ serviceId: services[0]._id, staffId: staff[0]._id, start: at(today, time), guestName: name, guestPhone: "" });
}

// ?busy: a full week, with breaks.
if (params.has("busy")) for (let ahead = 0; ahead < 7; ahead++) for (const [i, one] of staff.entries()) for (const [slot, time] of ["10:30", "13:00", "15:15", "17:30"].entries()) {
  if ((i * 7 + slot * 3 + ahead * 5) % 4 === 0 || (ahead === 0 && i < 4 && slot !== 1)) continue;
  const kind = [0, 3, 0, 1][(i + slot + ahead) % 4], able = services[kind].staffIds.includes(one._id) ? kind : 3, name = ["Maya Lin", "Lena Fischer", "Hugo Martin", "Priya Nair", "Noah Berg", "Emma Wilson", "Chen Wei"][(i * 3 + slot + ahead * 2) % 7];
  addAppointment({ serviceId: services[able]._id, staffId: one._id, start: at(day(ahead), time), guestName: name, guestPhone: `+66 81 000 ${1000 + i * 100 + slot * 10 + ahead}` });
}

const appointmentMoney = (a: Doc<"appointments">) => {
  const gross = a.amountPaid ?? (a.paymentStatus === "paid" ? a.price : 0), refunded = a.amountRefunded ?? 0, net = gross - refunded;
  return { gross, net, refunded, owed: a.status === "cancelled" || a.status === "no_show" ? 0 : a.price - net };
};
/** Open times on a day: a few fixed starts, the ones still ahead today. */
function openSlots({ serviceId, date, staffId }: { serviceId: Id<"services">; date: string; staffId?: Id<"staff"> }) {
  const svc = services.find((s) => s._id === serviceId);
  const who = (svc?.staffIds ?? []).filter((id) => !staffId || id === staffId);
  return ["10:30", "12:00", "13:30", "15:00", "16:30", "18:00"]
    .map((time) => at(date, time))
    .filter((start) => start > Date.now() && who.length > 0)
    .map((start) => ({ start, staffIds: who, autoStaffId: who[0] }));
}

// ---------- A booking in the hand ----------

const addOn = (n: number, name: string, durationMin: number, price: number, of: number[]) => ({
  _id: fid<"serviceAddOns">("addon", n) as Id<"serviceAddOns">, _creationTime: 0, name, durationMin, price: bahtToSatang(price), serviceIds: of.map((i) => services[i]._id), categories: [], status: "active" as const, sort: n, createdAt: 0, updatedAt: 0,
}) as unknown as Doc<"serviceAddOns">;
const lastMassage = (service: number, therapist: number, minutes: number, daysAgo: number) => ({
  serviceId: services[service]._id, service: services[service].name, minutes, addOnIds: [], staffId: staff[therapist]._id, therapist: staff[therapist].name, start: at(day(-daysAgo), "14:00"),
});
/** `?beds=2` sets the number of beds, `?whenFull=never` what happens then, `?firstPlace=fair_turns` which place is first. */
let placesHeld = params.has("holdPlaces"), saveHeld: (() => void)[] | null = null, answersLost = false;
const spa: SpaDesk = {
  appointments: desk.appointments, staff, services, addOns: params.has("addOns") ? [addOn(1, "Herbal compress", 30, 400, [0, 1]), addOn(2, "Foot scrub", 0, 300, [0])] : [],
  hours: { from: "09:00", to: "20:00" }, breaks: params.has("busy") ? [0, 1, 2, 3, 4, 5, 6].flatMap((ahead) => [1, 2].map((n) => ({ staffId: staff[n]._id, start: at(day(ahead), "12:00"), end: at(day(ahead), "12:30") }))) : [],
  off: params.has("sick") ? [{ _id: fid<"staffTimeOff">("off", 999) as Id<"staffTimeOff">, _creationTime: 0, staffId: staff[0]._id, start: resortMidnight(today), end: resortMidnight(today) + DAY_MS, label: "Sick" }] : [],
  waiting: [],
  beds: { have: Number(params.get("beds") ?? 0), whenFull: (params.get("whenFull") ?? "warn") as SpaDesk["beds"]["whenFull"] },
  rule: (params.get("firstPlace") ?? "soonest") as SpaDesk["rule"],
  held: () => placesHeld,
  guests: [
    ...desk.stays.filter((s) => s.status !== "cancelled").map((s) => ({ name: s.guestName, phone: s.guestPhone, bookingId: s._id, villaName: properties.find((p) => p._id === s.propertyId)!.name, checkIn: s.checkIn, checkOut: s.checkOut })),
    { name: "Mayumi Sato", phone: "+81 90 5555 4821", customerId: "fxcust000001" as Id<"customers">, last: lastMassage(1, 0, 90, 30) },
    { name: "Ruth Sample", phone: "+44 20 5555 7777", email: "ruth@example.com", customerId: "fxcust000002" as Id<"customers">, last: lastMassage(0, 2, 60, 9), sessions: [{ serviceIds: [services[0]._id], minutes: [60], left: 3 }] },
  ],
  rules: {}, offBill: [], tells: params.has("tells"), asksPressure: params.has("pressure") ? [services[0]._id] : [],
  add: (fields) => Object.assign(addAppointment(fields), { notes: fields.notes, payPlan: fields.payPlan, askedStaffId: fields.askedStaffId, ...(fields.durationMin ? timesFor(fields.start, fields.durationMin) : {}) }),
};
const breakBlock = ({ staffId, start, end }: SpaDesk["breaks"][number]) => {
  const original = { start: resortTime24(start), end: resortTime24(end), label: "Break" };
  return { staffId, start, end, label: "Break", kind: "break" as const, date: resortTodayIso(start), original, plan: { shifts: [{ start: "09:00", end: "20:00" }], breaks: [original] }, override: false };
};
const timesFor = (start: number, minutes: number) => ({ end: start + minutes * 60_000, blockedUntil: start + (minutes + 15) * 60_000, serviceDurationMin: minutes });
const spaBackend = spaDeskBackend(spa);
/** Every write of the spa is listed; `window.desk.holdSaves()` keeps the answers back until it is called again. */
const spaMutations = Object.fromEntries(Object.entries(spaBackend.mutations).map(([name, run]) => [name, async (args: never) => {
  write(name.split(":")[1], args);
  const result = structuredClone(run(args));
  if (answersLost) throw new Error("The connection dropped. Try again.");
  if (saveHeld) {
    // Saved, but nobody hears of it yet.
    notifyFixtureStore();
    await new Promise<void>((resolve) => saveHeld!.push(resolve));
  }
  return result;
}]));

/*
 * Calendar layouts saved on "the server", one set per signed-in identity: like the real rows (keyed by
 * the token identifier), they follow the mock Clerk user id (clerk-mock.tsx: ?clerkUser=, else
 * user_<?account=>), so a re-created identity with the same email has its own, empty set. Like a real backend they survive a
 * reload (this tab's sessionStorage). ?prefs={"staff":{...}} seeds the signed-in account only while it
 * has nothing saved, as if it was saved on another device. Network conditions:
 *   holdPrefs=1    the layout query stays loading until the "fixture-release-prefs" event
 *   slowPrefs=<ms> each layout write settles after that delay
 *   failPrefs=1    each layout write fails
 */
const PREFERENCES_KEY = "fixture.calendarPreferences";
const IDENTITY = params.get("clerkUser") ?? `user_${params.get("account") ?? "fixture"}`;
const accounts: Record<string, Record<string, Record<string, unknown>>> = JSON.parse(sessionStorage.getItem(PREFERENCES_KEY) ?? "{}");
if (!accounts[IDENTITY] && params.has("prefs")) accounts[IDENTITY] = JSON.parse(params.get("prefs")!);
const preferences: Record<string, Record<string, unknown>> = (accounts[IDENTITY] ??= {});
const savePreferences = () => sessionStorage.setItem(PREFERENCES_KEY, JSON.stringify(accounts));
let holdPreferences = params.has("holdPrefs");
window.addEventListener("fixture-release-prefs", () => {
  holdPreferences = false;
  notifyFixtureStore();
});
async function preferenceWrite(name: string, args: Record<string, unknown>, apply: () => void) {
  write(name, args);
  const delay = Number(params.get("slowPrefs") ?? 0);
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
  if (params.has("failPrefs")) throw new Error("The network dropped. Try again.");
  apply();
  savePreferences();
  return null;
}

function write(name: string, args: unknown) {
  desk.calls.push({ name, args });
}
function fresh(s: Stay, expectedRevision: number) {
  if (s.revision !== expectedRevision) throw new Error("This booking changed. Reload and try again.");
  s.revision += 1;
}

// ?register=2: Maya's stay is for four guests, two of them registered, and this desk may register them; not with &closed.
const maya = desk.stays[1];
if (params.has("register")) {
  access.capabilities.guestRegistration = true;
  maya.guests = 4;
}
/** What each visit was before its last step, for that step's Undo. */
const lastStep = new Map<string, string>();
const register = params.has("register") ? guestRegister(maya, Number(params.get("register")), write, params.has("closed")) : null;

registerFixtureFunctions({
  queries: {
    ...spaBackend.queries,
    ...register?.queries,
    ...(params.has("frontdesk") ? { "services/guests:guestsToBook": () => { throw new Error("Not authorized"); } } : {}),
    "settings/settings:publicProfile": () => ({ businessName: "Auralis Cove", checkInTime: "14:00", checkOutTime: "11:00", guestPolicy: { newStayHoldMinutes: 120 } }),
    "bookings/calendar/openStays:openStays": (args: { from: string; to: string; bookingId?: string }) => {
      const asked = JSON.stringify(args);
      if (!villaQuestions.includes(asked)) villaQuestions.push(asked);
      return nights.openStays(args);
    },
    "bookings/stayAddOns:listStayAddOns": () => extrasForSale,
    "bookings/admin:listCalendarProperties": () => properties,
    "bookings/admin:listForAdmin": ({ from, to, propertyId, before }: { from: string; to: string; propertyId?: string; before?: { from: string; to: string } }) => propertyId === heldVilla ? undefined : ({
      properties: properties.filter((property) => !propertyId || property._id === propertyId), dateBlocks: nightBlocks, complete: true,
      ...(before ? { before: params.has("lastYear") ? properties.slice(0, 3).map((property, index) => ({ propertyId: property._id, sold: 9 - index * 3, sellable: 14 - index, blocked: index })) : [] } : {}),
      blocks: [...!params.has("otherSites") || otherSite.opened ? [] : siteNightsLeft().map((n) => ({ propertyId: properties[1]._id, date: day(n), source: "airbnb", stay: otherSite.id, name: otherSite.guestName })), ...closedNights],
      // `?extras`: Ken arrives today with breakfast to pay and a pick-up already paid.
      bookings: desk.stays.filter((s) => s.checkIn < to && s.checkOut > from && (!propertyId || s.propertyId === propertyId)).map(toAdmin).map((row) => !params.has("extras") || row.guestName !== "Ken Tanaka" ? row : { ...row, extrasDue: 140000, extras: [
        { lineId: "breakfast" as Id<"orderLines">, orderId: "bill-12" as Id<"orders">, order: "Order #12", name: "Breakfast", qty: 4, amount: 140000, paid: false, note: "One guest has a nut allergy", detail: undefined, date: undefined, time: undefined, flight: undefined },
        { lineId: "pickup" as Id<"orderLines">, orderId: "bill-11" as Id<"orders">, order: "Order #11", name: "Airport pick-up", qty: 1, amount: 90000, paid: true, detail: undefined, date: row.checkIn, time: "14:30", flight: "XY 208", note: undefined },
      ] }),
    }),
    "bookings/calendar/siteStays:get": () => {
      const left = siteNightsLeft(), guests = siteGuests();
      return {
        ...otherSite, guests: guests.map((s) => ({ bookingId: s._id, name: s.guestName, start: s.checkIn, end: s.checkOut })), free: left.length ? { start: day(left[0]), end: day(left.at(-1)! + 1) } : null,
        villaId: properties[1]._id, villa: properties[1].name, maxGuests: 6,
      };
    },
    "bookings/admin:listAgents": () => ["Able Tours", "Sun Trips"],
    "bookings/admin:stayAppointments": ({ bookingId }: { bookingId: string }) => ({
      appointments: desk.appointments.filter((a) => a.bookingId === bookingId).sort((a, b) => a.start - b.start).map((a) => ({
        _id: a._id, serviceName: a.serviceNameSnapshot ?? "Spa", start: a.start, price: a.price,
        currency: a.currency, status: a.status, paymentStatus: a.paymentStatus, due: visitOwed(a, todayRange) ? a.price : 0, onOrder: null,
        therapist: a.staffNameSnapshot ?? "", revision: a.revision ?? 0, stays: a.status === "booked" || a.status === "arrived" ? null : "over",
      })),
      spaDue: spaDue(find(bookingId)!), complete: true,
    }),
    "bookings/admin:getForAdmin": ({ bookingId }: { bookingId: string }) => {
      desk.stayReads += 1;
      const s = find(bookingId);
      return s ? detail(s) : null;
    },
    "bookings/admin:datesHeldUntil": () => null,
    "bookings/admin:quoteStayFinal": () => null,
    "notifications/admin:beforeStayChange": ({ bookingId }: { bookingId: string }) => spa.tells ? { apps: find(bookingId)?.guestEmail ? ["email"] : [], soon: true, held: false, nothing: find(bookingId)?.guestEmail ? null : "no_app", confirmation: false, canSkip: true } : null,
    "bookings/admin:quoteBookingEdit": ({ bookingId, propertySlug, checkIn, checkOut, clearPriceOverride }: { bookingId: string; propertySlug: string; checkIn: string; checkOut: string; clearPriceOverride?: boolean }) => {
      const s = find(bookingId)!, to = properties.find((property) => property.slug === propertySlug)!, moves = to._id !== s.propertyId;
      const total = (moves || clearPriceOverride ? to.pricePerNight : Math.round(s.total / nightsBetweenIso(s.checkIn, s.checkOut))) * nightsBetweenIso(checkIn, checkOut);
      return { subtotal: total, discountAmount: 0, total, currency: "THB", promotion: null, couponRemoved: false, repriced: true, ...(moves ? { movingGuests: s === maya ? register?.moving() ?? null : null } : {}) };
    },
    "bookings/admin:bookingFinancials": ({ bookingId }: { bookingId: string }) => {
      const s = find(bookingId);
      return s ? financials(s) : null;
    },
    "bookings/admin:findStays": ({ query }: { query: string }) => {
      desk.stayReads += 1;
      const text = query.trim().toLowerCase();
      const stays = desk.stays.filter((s) =>
        [s.guestName, s.guestPhone, s.guestEmail, s.confirmationCode].some((value) => value?.toLowerCase().includes(text))
      ).map(toAdmin);
      return { stays, more: false, older: false };
    },
    "pos/orders:ordersForBooking": (source: { bookingId?: string; appointmentId?: string }) => {
      const s = source.bookingId ? find(source.bookingId) : undefined;
      const a = source.appointmentId ? desk.appointments.find((row) => row._id === source.appointmentId) : undefined;
      const m = s ? money(s) : a ? appointmentMoney(a) : null;
      if (!m) return null;
      return { balance: { total: s ? s.total : a!.price, paid: m.net, owed: m.owed, refunded: 0, credit: s ? money(s).credit : 0 }, activeOrder: null, orders: [], discardedOrders: [], refunds: [] };
    },
    "settings/calendarPreferences:get": ({ calendar }: { calendar: string }) => (holdPreferences ? undefined : preferences[calendar] ?? null),
    "services/admin:listServices": () => services,
    // Who a chat is with, for a booking opened from it; ?nobodyChat: it says nothing of them.
    "services/chatTimes:guest": () => params.has("nobodyChat") ? { name: "", email: "", phone: "" } : { name: "Marta Silva", email: "marta@example.com", phone: "+351 555 010 020", language: "es" as const },
    "services/admin:listStaff": () => staff,
    "services/admin:listSchedule": ({ from, to, lists }: { from: number; to: number; lists?: boolean }) => {
      const shifts = [];
      for (let start = resortMidnight(resortTodayIso(from)); start < to; start += DAY_MS) {
        const date = resortTodayIso(start + 12 * 3_600_000);
        for (const p of staff) shifts.push({ staffId: p._id, start: Math.max(from, at(date, "09:00")), end: Math.min(to, at(date, "20:00")) });
      }
      return {
        ...(lists === false ? { staff: [], services: [] } : { staff, services }), blocks: [
          ...spa.breaks.filter((rest) => rest.start < to && rest.end > from).map(breakBlock),
          ...spa.off.filter((off) => off.start < to && off.end > from).map((off) => ({ staffId: off.staffId, start: off.start, end: off.end, label: off.label, kind: "time_off" as const, timeOff: off })),
        ], shifts: shifts.filter((s) => s.end > s.start),
        appointments: desk.appointments.filter((a) => a.start < to && a.blockedUntil > from).sort((a, b) => a.start - b.start),
        beds: spa.beds.have ? { have: spa.beds.have, inUse: bedSteps(desk.appointments.filter((a) => blocksTime(a) && a.start < to && a.blockedUntil > from).map((a) => [a.start, a.blockedUntil])) } : undefined,
      };
    },
    "services/admin:findOpenSlots": openSlots,
    // Moving an appointment: the same open starts for its service, everyone who performs it.
    "services/admin:rescheduleOptions": ({ appointmentId, date }: { appointmentId: string; date: string }) => {
      const a = desk.appointments.find((row) => row._id === appointmentId)!;
      const svc = services.find((s) => s._id === a.serviceId)!;
      return { staff: staff.filter((p) => svc.staffIds.includes(p._id)).map(({ _id, name }) => ({ _id, name })), slots: openSlots({ serviceId: svc._id, date }) };
    },
    "services/admin:dayForMove": ({ appointmentId, staffId, date }: { appointmentId: string; staffId: string; date: string }) => {
      const midnight = at(date, "00:00"), minute = (time: number) => Math.round((time - midnight) / 60_000);
      return { workStartMin: minute(at(date, spa.hours.from)), workEndMin: minute(at(date, spa.hours.to)), busyBlocks: desk.appointments.filter((one) => one._id !== appointmentId && one.staffId === staffId && one.status !== "cancelled" && one.status !== "no_show" && one.start >= midnight && one.start < midnight + DAY_MS).map((one) => ({ startMin: minute(one.start), endMin: minute(one.blockedUntil), label: "Booked" })) };
    },
    "services/admin:findNextOpenSlot": () => ({ slot: null, from: now, through: now + 13 * DAY_MS }),
    "bookings/admin:searchAttachableStays": ({ query, date }: { query: string; date: string }) => ({
      limited: false,
      stays: desk.stays.filter((s) => s.status !== "cancelled" && s.checkIn <= date && s.checkOut >= date && s.guestName.toLowerCase().includes(query.trim().toLowerCase())).map((s) => ({
        _id: s._id, guestName: s.guestName, villaName: properties.find((p) => p._id === s.propertyId)!.name,
        checkIn: s.checkIn, checkOut: s.checkOut, status: s.status, confirmationCode: s.confirmationCode,
      })),
    }),
    "services/admin:previewAppointmentTime": () => ({ warnings: [], needsReason: false, problem: null }),
    "services/admin:getAppointmentReference": () => null,
    "services/admin:getAppointmentFinancials": ({ appointmentId }: { appointmentId: string }) => {
      const a = desk.appointments.find((row) => row._id === appointmentId)!;
      const payments = a.amountPaid ? [{ _id: `pay-${a._id}`, status: "recorded", amount: a.amountPaid, refunded: a.amountRefunded ?? 0, method: "cash", origin: "manual", kind: "full", effectiveAt: now, recordedAt: now, recordedBy: "desk@example.test" }] : [];
      return { orders: [], payments, refunds: [], money: appointmentMoney(a), revision: a.revision ?? 0, legacyManualPayment: null, unitemised: 0,
        session: scenario === "cancel" && a.guestName === "Ken Tanaka" ? { packageName: "Thai 5", total: 5, left: 3, orderId: "fxbill000002" } : null };
    },
    "pos/orders:appointmentFees": () => [],
  },
  mutations: {
    ...register?.mutations,
    ...spaMutations,
    "bookings/calendar/siteStays:openStays": (args: { stayIds: string[] }) => {
      write("openStays", args);
      otherSite = { ...otherSite, opened: true };
      return { opened: 1 };
    },
    "bookings/calendar/siteGuests:addGuest": (args: { stayId: string; checkIn: string; checkOut: string; guestName: string; guests: number; guestPhone?: string; guestEmail?: string }) => {
      write("addGuest", args);
      if (params.has("addGuestFails") && desk.calls.filter((call) => call.name === "addGuest").length === 1) throw new Error("These nights were booked meanwhile. Look at the calendar.");
      const added = stay(60 + desk.stays.length, { propertyId: properties[1]._id, guestName: args.guestName, guestPhone: args.guestPhone ?? "", guestEmail: args.guestEmail, checkIn: args.checkIn, checkOut: args.checkOut, guests: args.guests, total: 0, status: "confirmed", confirmationCode: "CONF-2026-SITE", bookedThrough: "airbnb", paidOn: "airbnb" });
      added.source = "admin";
      desk.stays.push(added);
      return { bookingId: added._id, revision: added.revision };
    },
    "bookings/calendar/siteGuests:undoGuest": (args: { bookingId: string; expectedRevision: number }) => {
      write("undoGuest", args);
      desk.stays = desk.stays.filter((s) => s._id !== args.bookingId);
      return null;
    },
    "bookings/commands/createBooking:createBooking": async (args: { idempotencyKey?: string; propertySlug: string; guestName: string; guestPhone: string; guestEmail?: string; checkIn: string; checkOut: string; guests: number; confirmed?: boolean; holdUntilPaid?: boolean; undo?: boolean; priceOverride?: { total: number; reason: string }; bookedThrough?: BookedThrough; agentName?: string; heardFrom?: HeardFrom }) => {
      write("createBooking", args);
      const before = args.idempotencyKey && createdBy.get(args.idempotencyKey);
      if (before && before.what !== JSON.stringify(args)) throw new Error("This booking was already created with different details. Open it from the calendar to edit it.");
      if (before) return await answered(before.id);
      const property = properties.find((p) => p.slug === args.propertySlug)!;
      if (args.undo) nights.check(property._id, args.checkIn, args.checkOut);
      const made = stay(80 + desk.stays.length + createdBy.size, {
        propertyId: property._id, guestName: args.guestName, guestPhone: args.guestPhone, guestEmail: args.guestEmail, checkIn: args.checkIn, checkOut: args.checkOut, guests: args.guests,
        total: args.priceOverride?.total ?? property.pricePerNight * nightsBetweenIso(args.checkIn, args.checkOut), status: args.confirmed ? "confirmed" : "pending", confirmationCode: "CONF-2026-NEW",
        bookedThrough: args.bookedThrough, agentName: args.agentName, heardFrom: args.heardFrom, ...(args.holdUntilPaid ? { heldUntil: Date.now() + 120 * 60_000 } : {}), ...(args.priceOverride ? { custom: args.priceOverride } : {}),
      });
      made.source = "admin";
      desk.stays.push(made);
      if (args.idempotencyKey) createdBy.set(args.idempotencyKey, { id: made._id, what: JSON.stringify(args) });
      if (args.undo) nights.keep(args.idempotencyKey, made._id, null);
      return await answered(made._id);
    },
    "bookings/calendar/addDateBlocks:addDateBlocks": ({ propertyIds, ...range }: { propertyIds: Id<"properties">[]; start: string; end: string; reason: string }) => {
      write("addDateBlocks", { propertyIds, ...range });
      return propertyIds.map((propertyId) => {
        const blockId = fid<"dateBlocks">("block", 10 + desk.calls.length + nightBlocks.length) as Id<"dateBlocks">;
        nightBlocks = [...nightBlocks, { _id: blockId, propertyId, ...range }];
        return { propertyId, blockId, error: null };
      });
    },
    "bookings/calendar/removeDateBlock:removeDateBlock": ({ blockId, also = [] }: { blockId: string; also?: { blockId: string }[] }) => {
      write("removeDateBlock", { blockId, also });
      nightBlocks = nightBlocks.filter((one) => ![blockId, ...also.map((other) => other.blockId)].includes(one._id));
      return null;
    },
    "bookings/commands/undoStay:undoStay": (args: { key: string }) => {
      write("undoStay", args);
      return nights.undoStay(args);
    },
    "bookings/commands/editBooking:editBooking": async (args: { bookingId: string; expectedRevision: number; guestName: string; guests: number; propertyId?: Id<"properties">; checkIn?: string; checkOut?: string; priceOverride?: { total: number; reason: string } | null; expectedPrice?: { total: number }; moveGuests?: boolean; undoKey?: string; bookedThrough?: BookedThrough | null; agentName?: string }) => {
      write("editBooking", args);
      const s = find(args.bookingId)!, before = structuredClone(s);
      const moves = args.propertyId !== undefined && args.propertyId !== s.propertyId;
      if (moves && s === maya && register?.moving() && !args.moveGuests) throw new Error("Remove the staying guests before moving this booking to another villa.");
      if (args.undoKey) nights.check(args.propertyId ?? s.propertyId, args.checkIn ?? s.checkIn, args.checkOut ?? s.checkOut, s._id);
      fresh(s, args.expectedRevision);
      Object.assign(s, { guestName: args.guestName, guests: args.guests }, moves ? { propertyId: args.propertyId } : {}, args.bookedThrough === undefined ? {} : { bookedThrough: args.bookedThrough ?? undefined, agentName: args.agentName },
        args.undoKey ? { checkIn: args.checkIn ?? s.checkIn, checkOut: args.checkOut ?? s.checkOut, custom: args.priceOverride ?? undefined, total: args.priceOverride?.total ?? args.expectedPrice?.total ?? s.total } : {});
      nights.keep(args.undoKey, s._id, before);
      return await answered(args.undoKey ? { undo: true } : null);
    },
    "bookings/calendar/siteStays:setName": (args: { stayId: string; name: string }) => {
      write("setName", args);
      otherSite = { ...otherSite, guestName: args.name || undefined };
      return null;
    },
    "settings/calendarPreferences:update": ({ calendar, ...changes }: { calendar: string } & Record<string, unknown>) =>
      preferenceWrite("updateCalendarPreferences", { calendar, ...changes }, () => {
        preferences[calendar] = { ...preferences[calendar], calendar, ...changes, updatedAt: Date.now() };
      }),
    "settings/calendarPreferences:reset": ({ calendar }: { calendar: string }) =>
      preferenceWrite("resetCalendarPreferences", { calendar }, () => {
        delete preferences[calendar];
      }),
    "pos/commands/openStayCheckout:openStayCheckout": async ({ bookingId }: { bookingId: Id<"bookings"> }) => {
      write("openStayCheckout", { bookingId });
      if (!checkout) throw new Error("Checkout is unavailable in the linked-resort fixture");
      const actions = checkout.useActions();
      const { orderId } = await actions.openOrderFor({ bookingId });
      const added: Id<"appointments">[] = [];
      const skipped: { appointmentId: Id<"appointments">; reason: string }[] = [];
      for (const a of desk.appointments.filter((a) => a.bookingId === bookingId)) {
        try {
          await actions.attach({ orderId, appointmentId: a._id });
          added.push(a._id);
        } catch (err) {
          skipped.push({ appointmentId: a._id, reason: err instanceof Error ? err.message : String(err) });
        }
      }
      return { orderId, added, skipped };
    },
    "bookings/commands/recordPayment:recordPayment": (args: { bookingId: string; expectedRevision: number; expectedAmount: number; amount?: number; method: string; effectiveAt: number; idempotencyKey: string }) => {
      write("recordPayment", args);
      const s = find(args.bookingId)!;
      if (money(s).owed !== args.expectedAmount) throw new Error("The balance changed. Review it again.");
      fresh(s, args.expectedRevision);
      s.payments.push({ _id: `pay-${args.idempotencyKey}`, amount: args.amount ?? args.expectedAmount, method: args.method, origin: "manual", effectiveAt: args.effectiveAt });
      // A deposit leaves the status as it is; paid in full, the stay is confirmed.
      if (!money(s).owed) s.status = "confirmed";
      return { paymentId: s.payments.at(-1)!._id, replayed: false, revision: s.revision };
    },
    "bookings/commands/cancelStay:cancelStay": (args: { bookingId: string; expectedRevision: number; undoKey?: string }) => {
      write("cancelStay", args);
      const s = find(args.bookingId)!, before = structuredClone(s);
      fresh(s, args.expectedRevision);
      s.status = "cancelled";
      nights.keep(args.undoKey, s._id, before);
      return args.undoKey ? { replayed: false, undo: true } : null;
    },
    "bookings/commands/updateBooking:recordStayStatus": (args: { bookingId: string; expectedRevision: number; status: "checked_in" | "checked_out" | "not_checked_in" }) => {
      write("recordStayStatus", args);
      const s = find(args.bookingId)!;
      fresh(s, args.expectedRevision);
      s.stayStatus = args.status === "not_checked_in" ? undefined : args.status;
      return null;
    },
    "bookings/commands/updateBooking:stillComing": (args: { bookingId: string; expectedRevision: number }) => {
      write("stillComing", args);
      const s = find(args.bookingId)!;
      fresh(s, args.expectedRevision);
      s.stillComingOn = today;
      return null;
    },
    "bookings/commands/updateBooking:updateBooking": (args: { bookingId: string; action: "confirm" | "cancel"; expectedRevision: number }) => {
      write("updateBooking", args);
      const s = find(args.bookingId)!;
      if (args.action === "confirm" && params.has("confirmFails")) throw new Error("This booking changed. Look at it again.");
      fresh(s, args.expectedRevision);
      s.status = args.action === "confirm" ? "confirmed" : "cancelled";
      return null;
    },
    "services/commands/createAppointment:createAppointment": (args: { serviceId: Id<"services">; start: number; staffId?: Id<"staff">; guestName: string; guestPhone: string; guestEmail?: string; bookingId?: Id<"bookings">; customerId?: string; undoKey?: string }) => {
      write("createAppointment", args);
      const svc = services.find((s) => s._id === args.serviceId)!;
      const created = addAppointment({ ...args, staffId: args.staffId ?? svc.staffIds[0] });
      if (args.undoKey) spaBackend.keepMade(args.undoKey, created._id);
      return { appointmentId: created._id, staffId: created.staffId, confirmationCode: created.confirmationCode, accessToken: "", rule: spa.rules[args.customerId ?? ""] ?? null };
    },
    "bookings/commands/setHeardFrom:setHeardFrom": (args: { bookingId: string; heardFrom: HeardFrom | null }) => {
      write("setHeardFrom", args);
      const s = find(args.bookingId)!;
      s.heardFrom = args.heardFrom ?? undefined;
      return null;
    },
    "bookings/commands/updateNotes:updateNotes": (args: { bookingId: string; notes: string }) => {
      write("updateNotes", args);
      return null;
    },
    "services/commands/rescheduleAppointment:rescheduleAppointment": (args: { appointmentId: string; start: number; staffId: Id<"staff"> }) => {
      write("rescheduleAppointment", args);
      const a = desk.appointments.find((row) => row._id === args.appointmentId)! as Doc<"appointments"> & { revision?: number };
      const shift = args.start - a.start;
      Object.assign(a, { start: a.start + shift, end: a.end + shift, blockedUntil: a.blockedUntil + shift, staffId: args.staffId, revision: (a.revision ?? 0) + 1 });
      return null;
    },
    "services/commands/correctAppointmentStatus:correctAppointmentStatus": (args: { appointmentId: string; status: Doc<"appointments">["status"]; expectedRevision: number }) => {
      write("correctAppointmentStatus", args);
      const a = desk.appointments.find((row) => row._id === args.appointmentId)! as { status: string; revision?: number };
      if ((a.revision ?? 0) !== args.expectedRevision) throw new Error("This appointment changed. Look at it again.");
      Object.assign(a, { status: args.status, revision: (a.revision ?? 0) + 1 });
      return null;
    },
    "services/commands/cancelAppointment:cancelAppointment": (args: { appointmentId: string; reason?: string; refunds?: { amount: number }[] }) => {
      write("cancelAppointment", args);
      const a = desk.appointments.find((row) => row._id === args.appointmentId)!;
      const back = (args.refunds ?? []).reduce((sum, one) => sum + one.amount, 0);
      Object.assign(a, { status: "cancelled", cancellationReason: args.reason, revision: (a.revision ?? 0) + 1, ...(back ? { amountRefunded: back, paymentStatus: "refunded" } : {}) });
      return null;
    },
    "services/commands/updateAppointmentStatus:updateAppointmentStatus": (args: { appointmentId: string; status: Doc<"appointments">["status"] }) => {
      write("updateAppointmentStatus", args);
      const a = desk.appointments.find((row) => row._id === args.appointmentId)! as { status: string; revision?: number };
      lastStep.set(args.appointmentId, a.status);
      a.status = args.status;
      a.revision = (a.revision ?? 0) + 1;
      return { undo: args.status !== "completed" };
    },
    "services/commands/undoAppointmentStep:undoAppointmentStep": (args: { appointmentId: string; expectedRevision: number }) => {
      write("undoAppointmentStep", args);
      const a = desk.appointments.find((row) => row._id === args.appointmentId)! as { status: string; revision?: number };
      if ((a.revision ?? 0) !== args.expectedRevision) throw new Error("It changed since, so it can’t be undone here. Change the status by hand.");
      Object.assign(a, { status: lastStep.get(args.appointmentId), revision: args.expectedRevision + 1 });
      return null;
    },
  },
});

// ---------- Checkout behind the desk ----------

type DeskCheckout = Awaited<ReturnType<typeof createFixtureBackend>>;
window.print = () => {
  document.body.dataset.printed = String(Number(document.body.dataset.printed ?? 0) + 1);
};

type Route = { kind: "desk" } | { kind: "order"; orderId: OrderId | null } | { kind: "receipt"; orderId: OrderId };
function routeFor(href: string, checkout: DeskCheckout): Route | Promise<Route> {
  const url = new URL(href, location.origin);
  if (url.pathname.startsWith("/admin/receipt/")) return { kind: "receipt", orderId: url.pathname.split("/").pop() as OrderId };
  if (!url.pathname.startsWith("/admin/checkout")) return { kind: "desk" };
  const order = url.searchParams.get("order");
  const booking = url.searchParams.get("booking");
  const appointment = url.searchParams.get("appointment");
  // As the checkout page: ?booking= / ?appointment= open (or reuse) the source's order.
  if (booking || appointment) {
    return checkout.useActions()
      .openOrderFor(booking ? { bookingId: booking as Id<"bookings"> } : { appointmentId: appointment as Id<"appointments"> })
      .then(({ orderId }) => ({ kind: "order" as const, orderId }));
  }
  return { kind: "order", orderId: (order as OrderId | null) ?? null };
}

function Desk({ checkout }: { checkout: DeskCheckout }) {
  const [route, setRoute] = useState<Route>({ kind: "desk" }), [page, setPage] = useState(view);
  useEffect(() => {
    const show = (event: Event) => setPage((event as CustomEvent<string>).detail);
    window.addEventListener("fixture-page", show);
    return () => window.removeEventListener("fixture-page", show);
  }, []);
  useEffect(() => {
    const go = (event: Event) => {
      const next = routeFor((event as CustomEvent<string>).detail, checkout);
      if (next instanceof Promise) void next.then(setRoute);
      else setRoute(next);
    };
    window.addEventListener("fixture-navigation", go);
    return () => window.removeEventListener("fixture-navigation", go);
  }, [checkout]);
  return (
    <div className="min-h-dvh bg-background text-foreground" data-fixture-ready="" data-route={route.kind}>
      <header className="flex min-h-16 items-center border-b border-border bg-card/95 px-4 sm:px-6">
        <h1 className="truncate font-serif text-2xl font-semibold tracking-tight">
          {route.kind === "desk" ? (page === "staff" ? "Staff bookings" : "Hotel bookings") : route.kind === "receipt" ? "Receipt" : "Checkout"}
        </h1>
      </header>
      {route.kind === "desk" ? (
        page === "staff" ? (
          <div className="mx-auto flex w-full max-w-7xl flex-col px-4 py-4 sm:px-6 md:h-[calc(100dvh-4rem)] md:min-h-[40rem]">
            <AdminStaffBookingsView tab="calendar" />
          </div>
        ) : (
          <AdminBookingsView />
        )
      ) : (
        <>
          {route.kind === "receipt" ? (
            <div className="flex min-h-0 flex-1 overflow-y-auto">
              <ReceiptView orderId={route.orderId} onNewSale={() => setRoute({ kind: "order", orderId: null })} onOpenOrder={(orderId) => setRoute({ kind: "order", orderId })} />
            </div>
          ) : (
            <div className="flex h-[calc(100dvh-4rem)] flex-col">
              <CheckoutView orderId={route.orderId} onOrderChange={(orderId) => setRoute({ kind: "order", orderId })} onPaid={(orderId) => setRoute({ kind: "receipt", orderId })} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

declare global {
  interface Window {
    desk: { calls: () => { name: string; args: unknown }[]; payments: () => Promise<Record<string, unknown>[]>; appointments: () => Doc<"appointments">[]; stayReads: () => number; preferences: () => typeof accounts;
      /** Somebody else at another desk: changes the spa and tells every screen. */
      spa: (change: (spa: SpaDesk) => void) => void;
      /** The stays as they are, a change somebody makes at another desk, and answers that wait or never come. */
      /** From one page to the other, as the menu does: nothing is loaded again. */
      show: (page: "staff" | "hotel") => void; villaQuestions: () => { from: string; to: string; bookingId?: string }[];
      stays: () => Stay[]; changeStays: (change: (stays: Stay[]) => Stay[]) => void; holdStays: (held: boolean) => void; holdStaySaves: (held: boolean) => void; loseStayAnswers: (lost: boolean) => void; holdPlaces: (held: boolean) => void; holdSaves: (held: boolean) => void; /** Saves, but the answer never comes back. */ loseAnswers: (lost: boolean) => void };
  }
}
window.desk = { calls: () => desk.calls, payments: async () => checkout ? checkout.fixtureRows("orderPayments") : [], appointments: () => desk.appointments, stayReads: () => desk.stayReads, preferences: () => accounts,
  spa: (change) => { change(spa); notifyFixtureStore(); },
  show: (page) => { window.dispatchEvent(new CustomEvent("fixture-page", { detail: page })); }, villaQuestions: () => villaQuestions.map((asked) => JSON.parse(asked)),
  stays: () => structuredClone(desk.stays),
  changeStays: (change) => { desk.stays = change(desk.stays); notifyFixtureStore(); },
  holdStays: (held) => { staysHeld = held; notifyFixtureStore(); },
  loseStayAnswers: (lost) => { stayAnswersLost = lost; },
  holdStaySaves: (held) => { const waiting = stayHeld; stayHeld = held ? [] : null; waiting?.forEach((go) => go()); },
  holdPlaces: (held) => { placesHeld = held; notifyFixtureStore(); },
  loseAnswers: (lost) => { answersLost = lost; },
  holdSaves: (held) => { const waiting = saveHeld; saveHeld = held ? [] : null; waiting?.forEach((go) => go()); },
};

const checkout = directResortLink ? null : await createFixtureBackend({ staff: { role: "manager", email: EMAIL } });

// ---------- Scenarios: open straight on one state ----------

/** Polls until `find` returns something (the screens load their queries first). */
async function until<T>(find: () => T | null | undefined, timeout = 8000): Promise<T> {
  const end = performance.now() + timeout;
  for (;;) {
    const found = find();
    if (found) return found;
    if (performance.now() > end) throw new Error("Scenario: the expected control never appeared");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const button = (name: string, root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name);
const dialogNamed = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[role=dialog]")].find((d) => d.querySelector("h2")?.textContent?.trim() === name);
function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
/** A stay's sheet as staff open it: its calendar entry, then Details where a popover comes first. */
async function openStay(guest: string) {
  const entry = await until(() => [...document.querySelectorAll<HTMLElement>("[data-slot=event-calendar-event]")].find((el) => el.textContent?.includes(guest)));
  entry.click();
  const next = await until(() => dialogNamed(guest) ?? button("Details"));
  if (next instanceof HTMLButtonElement) next.click();
  const sheet = await until(() => dialogNamed(guest));
  const source = await until(() => sheet.querySelector<HTMLElement>("[data-testid=booking-heard-from], [data-testid=booking-marketing-source]"));
  source.scrollIntoView({ block: "center" });
}
async function openScenario() {
  if (scenario === "new-booking-heard-from") {
    (await until(() => button("More calendar tools"))).click();
    (await until(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) => item.textContent?.startsWith("New booking, all fields")))).click();
    // Looked up afresh each time: a frame of the same name stands in until the form's code is there.
    typeInto(await until(() => dialogNamed("New booking")?.querySelector<HTMLInputElement>("#nb-name")), "Somchai Prasert");
    const dialog = await until(() => dialogNamed("New booking"));
    // On a phone it is under "More".
    if (innerWidth < 640) dialog.querySelector<HTMLButtonElement>("[aria-controls=nb-more]")!.click();
    (await until(() => button("Phone", dialog))).click();
    dialog.querySelector("[data-testid=heard-from-chips]")?.scrollIntoView({ block: "center" });
  } else if (scenario === "stay-heard-from") await openStay("Ken Tanaka");
  else if (scenario === "stay-heard-from-set") await openStay("Maya Lin");
  else if (scenario === "stay-tracked-link") await openStay("Lena Fischer");
  else return;
  document.body.dataset.scenarioReady = scenario;
}
createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={{ ...en, ...commerceEn }}>
    <StaffAccessProvider access={access}>
      <ConfirmProvider>
        <UnsavedChangesBlocker />
        {/* `?tabbar` puts the real phone tab bar under the desk, as the admin frame does. */}
        {!checkout ? <AdminBranchProvider><StartAdminHotelRoute /></AdminBranchProvider>
          : params.has("tabbar") ? <SidebarProvider className="flex-col [--admin-tab-bar:4.0625rem] md:[--admin-tab-bar:0px]"><Desk checkout={checkout} /><AdminTabBar /></SidebarProvider>
            : <Desk checkout={checkout} />}
      </ConfirmProvider>
    </StaffAccessProvider>
  </IntlProvider>,
);
if (scenario) void openScenario();
