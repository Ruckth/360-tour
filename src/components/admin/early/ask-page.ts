import type { ConvexReactClient } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { DAY_MS, lateArrivalDay, resortMidnight, resortTodayIso } from "convex/shared/time";
import { deviceKey } from "@/components/checkout/pay-desk";
import { askStockPage } from "@/components/stock/ask-stock-pages";
import { rememberedView } from "@/lib/admin/use-calendar-preferences";
import { firstPage } from "@/shared/convex/first-page";
import type { AskEarly } from "@/shared/convex/kept-queries";
import { adminAccessRedirect, canOpenCustomers, canOpenResortDesk, type StaffAccessView } from "../admin-access";
import { CHATS_PAGE, FILTER_DEFAULTS } from "../admin-chat-filters";
import { dateLeftOn, hotelDays, hotelView, staffDays, staffView, todayBookingArgs } from "../calendar-days";
import { answered } from "../customer-visit/load/ask-ahead";
import { askProfile } from "../customers/ask-profile";
import { CUSTOMERS_PAGE } from "../customers/customer-filters";
import { asksForLinks } from "../customers/PageLink";

export type Who = { access: StaffAccessView; branchId: Id<"branches"> | undefined; userId: string | null | undefined; phone: boolean };
type Client = Pick<ConvexReactClient, "prewarmQuery" | "watchQuery">;

/*
 * What a page of the admin asks first, for a link that is about to be followed. Each question has the arguments of the
 * page itself, or it is asked twice; is only asked for somebody whose account says the page and that part of it are
 * theirs, so the server has nobody to refuse; and leaves no trace: no write, nothing that goes on record as opened, no
 * report that is counted on request (tests/browser/ask-early.spec.ts checks all three, person by person).
 */
/** `idle`: nobody is about to open it yet, so what every sale changes is left for the tap. */
export function askPage(client: Client, ask: AskEarly, href: string, who: Who, idle = false) {
  const { pathname, searchParams } = new URL(href, "http://admin.local");
  const { access, branchId } = who;
  if (adminAccessRedirect(pathname, searchParams.get("tab"), access) !== null) return;
  // A link into a page (one booking, a filter, a tab) opens on something else than its menu link does.
  const plain = searchParams.size === 0;
  if (pathname === "/admin/today") return askToday(ask, who, idle);
  if (pathname === "/admin/chats" && plain) return askChats(ask);
  if (pathname === "/admin/hotel" && plain) return askHotel(ask, who);
  if (pathname === "/admin/staff/calendar" && plain) return askSpa(ask, who);
  if (pathname === "/admin/checkout") return askCheckout(ask);
  if (pathname === "/admin/customers" && plain) return askCustomers(client, ask, access);
  if (pathname.startsWith("/admin/stock/") && plain && branchId) return askStockPage(ask, pathname, branchId, access);
}

function askChats(ask: AskEarly) {
  const { view: status, state: adminStatus, empty, channel } = FILTER_DEFAULTS;
  ask(api.messaging.adminChat.listSessions, { paginationOpts: { numItems: CHATS_PAGE, cursor: null }, status, adminStatus, empty, channel });
}

function askToday(ask: AskEarly, { access, branchId }: Who, idle: boolean) {
  const today = resortTodayIso(), start = resortMidnight(today), { capabilities } = access;
  if (canOpenResortDesk(access, "bookings")) {
    ask(api.bookings.admin.listForAdmin, todayBookingArgs(today));
    ask(api.bookings.calendar.siteStays.today, { seenOn: today });
    ask(api.notifications.admin.problems, {});
    ask(api.bookings.guestEmailDelivery.failed, {});
    ask(api.bookings.payments.stripe.hostedPaymentIssues, {});
  }
  if (capabilities.services) {
    ask(api.services.admin.listSchedule, { from: start, to: start + DAY_MS, appointmentsOnly: true });
    ask(api.services.admin.unclosedVisits, { today });
  }
  if (capabilities.checkout) ask(api.bookings.transferChecks.waiting, {});
  if (access.marketingCapabilities?.sales) ask(api.marketing.report.dayMoney, { day: today });
  if (canOpenCustomers(access)) {
    ask(api.pos.customerFollowUps.chaseDueCount, { today });
    ask(api.bookings.guestLinks.arrivalCustomers, { from: lateArrivalDay(), to: today });
  }
  if (asksForLinks(access)) ask(api.visits.pageLink.today, { seenOn: today });
  if (capabilities.checkout) ask(api.pos.commands.returnItems.toPay, {});
  if (branchId && (capabilities.operations || capabilities.stock)) {
    ask(api.commerce.stockToday.summary, { branchId, today });
    if (!idle && access.stockBranchIds?.includes(branchId)) ask(api.commerce.stockToday.lowStock, { branchId });
  }
  if (capabilities.marketing) ask(api.marketing.touchpoints.todayLine, { today });
}

/** The day its calendar opens on: the resort's, not the device's, or the one it was left on. */
function openingDay(calendar: "hotel" | "spa", { access }: Who) {
  const today = resortTodayIso();
  return dateLeftOn(calendar, access.email ?? "", today) ?? today;
}

function askHotel(ask: AskEarly, who: Who) {
  const { branchId, userId, phone } = who;
  ask(api.settings.calendarPreferences.get, { calendar: "hotel" });
  // With one villa chosen on this device, its calendar waits to hear that the villa is still there.
  if (chosenVilla(branchId) !== "all") ask(api.bookings.admin.listCalendarProperties, {});
  else ask(api.bookings.admin.listForAdmin, hotelDays(hotelView(rememberedView(userId, "hotel"), phone), phone, openingDay("hotel", who)));
  ask(api.bookings.admin.listForAdmin, todayBookingArgs(resortTodayIso()));
  ask(api.bookings.payments.stripe.pendingCaptureReviews, firstPage({}, 25));
  ask(api.bookings.payments.stripe.hostedPaymentIssues, {});
  ask(api.notifications.admin.problems, {});
  ask(api.bookings.guestEmailDelivery.failed, {});
}
function chosenVilla(branchId: string | undefined) {
  try { return localStorage.getItem(branchId ? `admin.hotel.villa:${branchId}` : "admin.hotel.villa") ?? "all"; } catch { return "all"; }
}

function askSpa(ask: AskEarly, who: Who) {
  const { userId, phone } = who;
  ask(api.settings.calendarPreferences.get, { calendar: "staff" });
  ask(api.services.admin.listSchedule, { ...staffDays(staffView(rememberedView(userId, "staff"), phone), phone, openingDay("spa", who)), lists: false });
  ask(api.services.admin.listStaff, {});
  ask(api.services.admin.listServices, { includeArchived: true });
  ask(api.services.payments.stripe.pendingCaptureReviews, firstPage({}, 25));
}

/** Not the paired displays: which tab this is takes a moment to settle, and no item waits for it. */
function askCheckout(ask: AskEarly) {
  ask(api.commerce.settings.getAccess, { deviceKey: deviceKey() });
  ask(api.pos.catalog.stableCatalog, {});
  ask(api.pos.catalog.recentCatalogRanking, {});
}

function askCustomers(client: Client, ask: AskEarly, access: StaffAccessView) {
  if (!access.companyScope) return;
  ask(api.pos.customers.customerLens, {});
  ask(api.pos.customers.listCustomers, { query: "", archived: false, today: resortTodayIso(), paginationOpts: { numItems: CUSTOMERS_PAGE, cursor: null } });
  ask(api.bookings.guestLinks.linkReviewCount, {});
  if (access.capabilities.manageTeam) ask(api.visits.erasure.unfinished, {});
  if (answered(client, api.pos.customers.customerLens, {})?.tagsView) ask(api.pos.customerTags.listTags, {});
}

/** A customer's page, as its link is pressed: resting a mouse on a list of names asks for nobody. `at`: the page it is on. */
export function askCustomer(ask: AskEarly, href: string, { access }: Who, at: string) {
  const id = /^\/admin\/customers\/([a-z0-9]{20,40})$/.exec(href)?.[1];
  // With the visit page on, its own links ask (customer-visit/load/ask-ahead).
  if (!id || access.customerSwitches?.visit || !canOpenCustomers(access)) return;
  const customerId = id as Id<"customers">;
  ask(api.pos.customers.getCustomer, { customerId, seenOn: resortTodayIso() });
  // A finger that scrolls the directory comes down on one row after another: the rest is asked as one of them opens.
  if (at === "/admin/customers") return;
  ask(api.pos.customers.customerLens, {});
  askProfile(ask, customerId, access);
}
