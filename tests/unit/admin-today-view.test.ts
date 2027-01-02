// @vitest-environment happy-dom
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { lateArrivalDay, resortMidnight } from "convex/shared/time";
import { serverTodayIso } from "@/components/admin/admin-bookings-shared";
import { addDaysIso } from "@/lib/booking/dates";

const mocks = vi.hoisted(() => ({ calls: [] as [string, unknown][], search: "", queue: { waiting: 3, inProgress: 0 } as unknown, complete: true, failHotel: false, failSpa: false, spaAddOns: undefined as unknown, late: [] as object[], overnight: [] as object[], refunds: [] as object[], sites: undefined as unknown, transfers: undefined as unknown, saved: [] as [string, unknown][], dropped: [] as string[], reads: {} as Record<string, unknown>, refuse: new Set<string>() }));
const today = serverTodayIso();
const stay = (id: string, checkIn: string, checkOut: string, owed = 0) => ({ _id: id, propertyId: "villa1", guestName: id, checkIn, checkOut, status: "confirmed", villaDue: owed, spaDue: 0, currency: "THB" });
function readMock(name: string, args: unknown) {
  mocks.calls.push([name, args]);
  if (args === "skip") return undefined;
  if (name in mocks.reads) return mocks.reads[name];
  if (name === "bookings/admin:listForAdmin") return mocks.failHotel ? new Error("Hotel unavailable") : { complete: mocks.complete, properties: [], villas: [{ _id: "villa1", name: "Sea Fern Villa", status: "active" }], bookings: [stay("a", today, addDaysIso(today, 2)), stay("b", today, addDaysIso(today, 1), 500), { ...stay("c", addDaysIso(today, -2), today), stayStatus: "checked_in" }, ...mocks.late] };
  if (name === "services/admin:listSchedule") {
    const start = resortMidnight(today);
    // Complete rows: a test on a set day can have any of these on its screen.
    const other = { staffId: "s1", staffNameSnapshot: "Ploy", guestName: "Other guest", serviceNameSnapshot: "Massage" };
    return mocks.failSpa ? new Error("Spa unavailable") : { appointments: [{ _id: "spaA", staffId: "s1", staffNameSnapshot: "Ploy", start: start + 82_800_000, end: start + 86_400_000, blockedUntil: start + 86_400_000, guestName: "Spa guest", serviceNameSnapshot: "Massage", status: "booked", ...(mocks.spaAddOns ? { serviceDurationMin: 45, addOns: mocks.spaAddOns } : {}) }, { ...other, _id: "off", start: start + 7_200_000, end: start + 10_800_000, status: "cancelled" }, { ...other, _id: "before", start: start - 3_600_000, end: start, status: "booked" }, ...mocks.overnight] };
  }
  if (name === "messaging/adminChat:queueCounts") return mocks.queue;
  if (name === "bookings/transferChecks:waiting") return mocks.transfers ?? { count: 0, more: false, rows: [] };
  if (name === "bookings/calendar/siteStays:today") return mocks.sites ?? { clashes: [], left: [], silent: [], news: [] };
  if (name === "notifications/admin:problems") return { failed: [], unsure: [], stuck: [], held: [], more: {}, paused: false };
  if (name === "bookings/guestEmailDelivery:failed") return [];
  if (name === "bookings/payments/stripe:hostedPaymentIssues") return { waiting: [], review: [] };
  if (name.endsWith("payments/stripe:pendingCaptureReviews")) return { page: [], isDone: true, continueCursor: "" };
  if (name === "services/cover:needsCover") return { rows: [], more: false };
  if (name === "services/admin:unclosedVisits") return { count: 0, more: false, since: null, days: 60 };
  if (name === "marketing/touchpoints:todayLine") return { referralsToDecide: 0, referralsCapped: false, couponsEnding: 0, couponsCapped: false };
  if (name === "pos/customerFollowUps:chaseDueCount") return { count: 3, more: false };
  if (name === "pos/commands/returnItems:toPay") return { rows: mocks.refunds, more: false };
  if (name === "bookings/guestLinks:arrivalCustomers") return [{ bookingId: "a", customerId: "cust_a", tier: "gold" }, { bookingId: "c", customerId: null, tier: null }];
  if (name === "bookings/guestLinks:todayCustomerLinks") return (args as { bookingIds: string[] }).bookingIds.includes("a") ? [{ bookingId: "a", customerId: "cust_a", tier: "gold" }] : [];
  return undefined;
}
vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("convex/react", () => ({
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) => async (args: unknown) => {
    if (mocks.refuse.has((args as { appointmentId?: string }).appointmentId ?? "")) throw new ConvexError("This appointment changed since you opened it.");
    mocks.saved.push([getFunctionName(reference), args]);
  },
  useQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => readMock(getFunctionName(reference), args),
  useQueries: (requests: Record<string, { query: Parameters<typeof getFunctionName>[0]; args: unknown }>) => {
    // Convex's subscription hook refreshes synchronously when the request identity changes.
    const [previous, setPrevious] = useState(requests);
    if (requests !== previous) {
      // A read that is no longer asked for is unsubscribed: asking again then runs it anew.
      for (const [key, request] of Object.entries(previous)) if (!requests[key]) mocks.dropped.push(getFunctionName(request.query));
      setPrevious(requests);
    }
    return Object.fromEntries(Object.entries(requests).map(([key, request]) => [key, readMock(getFunctionName(request.query), request.args)]));
  },
}));
vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));
vi.mock("@/platform/navigation", () => ({ useSearchParams: () => new URLSearchParams(mocks.search) }));
import { AdminTodayView } from "@/components/admin/AdminTodayView";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { TodayStrip } from "@/components/admin/TodayStrip";
import { PHUKET, staffAccessFor } from "./admin-shell-convex";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.calls = [];
  mocks.search = "";
  mocks.queue = { waiting: 3, inProgress: 0 };
  mocks.complete = true;
  mocks.failHotel = false;
  mocks.failSpa = false;
  mocks.spaAddOns = undefined;
  mocks.late = [];
  mocks.overnight = [];
  mocks.refunds = [];
  mocks.sites = undefined;
  mocks.transfers = undefined;
  mocks.saved = [];
  mocks.dropped = [];
  mocks.reads = {};
  mocks.refuse = new Set();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const linkCount = (href: string) => host.querySelector(`a[href="${href}"]`)?.textContent;
const region = (name: string) => host.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
/** The list's own row: the day board above has the same guests. */
const row = (list: string, href: string) => region(list)?.querySelector(`a[href="${href}"]`)?.textContent;
const lines = () => [...region("Waiting for you")?.querySelectorAll(":scope > div > ul > li > :first-child") ?? []].map((line) => line.textContent);
const button = (text: string | RegExp, inside: Element = host) => [...inside.querySelectorAll("button")].find((one) => typeof text === "string" ? one.textContent === text : text.test(one.textContent ?? ""))!;
const tap = (element: HTMLElement) => act(async () => element.click());
const spaHref = `/admin/staff/calendar?date=${today}&scope=open`;
const show = (access = staffAccessFor("manager")) => act(async () => root.render(createElement(StaffAccessProvider, { access }, createElement(AdminTodayView))));
const boss = () => ({ ...staffAccessFor("owner"), marketingCapabilities: { sales: true } as never });

describe("Today home (D01)", () => {
  it("gives a manager today's counts, each linking to its own list", async () => {
    await show();
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2");
    expect(linkCount("/admin/hotel?today=leaving")).toBe("Leaving1");
    expect(linkCount("/admin/hotel?today=balanceDue")).toBe("Balance due฿5");
    expect(host.querySelector('a[href="/admin/hotel?today=balanceDue"]')?.getAttribute("aria-label")).toBe("Balance due: 1 stay, ฿5");
    expect(linkCount(spaHref)).toBe("Spa · 1 open");
    expect(lines()).toContain("3 chats need you");
    expect(linkCount("/admin/chats")).toBe("3 chats need you");
    expect(row("Arrivals", "/admin/hotel?booking=b")).toContain("due");
    expect(row("Spa", `/admin/staff/calendar?date=${today}&appointment=spaA`)).toContain("Massage");
    expect(linkCount("/admin/checkout")).toBe("Open Checkout");
  });

  it("lists every arrival, departure and stay with money owed, with amounts, and folds a long day", async () => {
    mocks.late = Array.from({ length: 12 }, (_, n) => stay(`guest${String(n).padStart(2, "0")}`, today, addDaysIso(today, 2), 250_000));
    await show();
    const arrivals = region("Arrivals")!;
    expect(arrivals.querySelector("h2")?.textContent).toBe("Arrivals 14");
    expect(arrivals.querySelectorAll("li")).toHaveLength(8);
    await tap(button("Show all 14", arrivals));
    expect(arrivals.querySelectorAll("li")).toHaveLength(14);
    expect(region("Leaving")!.textContent).toContain("c");
    expect(region("Owing")!.querySelector("h2")?.textContent).toBe("Owing 13");
    expect(region("Owing")!.textContent).toContain("฿2,500");
    // The villa's name comes with the stays: the server sends Today no `properties`.
    for (const name of ["Arrivals", "Leaving", "Owing"]) expect(region(name)!.querySelector("[data-slot=row-subtitle]")?.textContent, name).toContain("Sea Fern Villa");
    // Nothing was read for these rows beyond the stays already loaded.
    expect(new Set(mocks.calls.filter(([name]) => name.startsWith("bookings/admin")).map(([name]) => name))).toEqual(new Set(["bookings/admin:listForAdmin"]));
  });

  it("draws the day above its lists: a bar opens what its row opens, says who, where, when and what is due, and asks nothing new", async () => {
    await show();
    const bar = (list: string, href: string) => host.querySelector(`ul[aria-label="${list}"] a[href="${href}"]`);
    expect(bar("Villas today", "/admin/hotel?booking=b")?.getAttribute("aria-label")).toBe("b, arriving, Sea Fern Villa, ฿5 due");
    expect(bar("Villas today", "/admin/hotel?booking=c")?.getAttribute("aria-label")).toBe("c, leaving, Sea Fern Villa");
    expect(bar("Therapists today", `/admin/staff/calendar?date=${today}&appointment=spaA`)?.getAttribute("aria-label")).toBe("23:00 to 00:00: Spa guest, Massage, with Ploy, Booked");
    // What the booking bar needs to know of each place.
    expect(host.querySelector<HTMLElement>('ul[aria-label="Villas today"] [data-villa]')?.dataset).toMatchObject({ villa: "villa1", day: today });
    expect(host.querySelector<HTMLElement>('[data-place][data-time="10:00"]')?.dataset).toMatchObject({ therapist: "s1", day: today });
    const reads = () => new Set(mocks.calls.filter(([name, args]) => args !== "skip" && /listForAdmin|listSchedule/.test(name)).map(([name, args]) => `${name} ${JSON.stringify(args)}`));
    expect(reads().size).toBe(2);
  });

  it("draws to each only what they may open", async () => {
    await show(staffAccessFor("manager", undefined, [PHUKET]));
    expect(host.querySelector('ul[aria-label="Villas today"]')).toBeNull();
    expect(host.querySelector('ul[aria-label="Therapists today"]')).not.toBeNull();
    await show({ ...staffAccessFor("manager"), capabilities: { ...staffAccessFor("manager").capabilities, services: false } });
    expect(host.querySelector('ul[aria-label="Villas today"]')).not.toBeNull();
    expect(host.querySelector('ul[aria-label="Therapists today"]')).toBeNull();
  });

  it("with more than eight villas keeps those with nobody today behind their number", async () => {
    const villas = Array.from({ length: 13 }, (_, n) => ({ _id: `villa${n}`, name: `Villa ${n}`, status: "active" }));
    const names = () => [...host.querySelectorAll('ul[aria-label="Villas today"] > li > :first-child')].map((one) => one.textContent);
    mocks.reads["bookings/admin:listForAdmin"] = { complete: true, properties: [], villas, bookings: [stay("a", today, addDaysIso(today, 2))] };
    await show();
    expect(names()).toEqual(["Villa 1"]);
    await tap(button("12 quiet"));
    expect(names()).toHaveLength(13);
    expect(button("12 quiet").getAttribute("aria-expanded")).toBe("true");
    // Few villas: all have their line. Not all read: none is called quiet.
    mocks.reads["bookings/admin:listForAdmin"] = { complete: true, properties: [], villas: villas.slice(0, 8), bookings: [stay("a", today, addDaysIso(today, 2))] };
    await show();
    expect(names()).toHaveLength(8);
    mocks.reads["bookings/admin:listForAdmin"] = { complete: false, properties: [], villas, bookings: [stay("a", today, addDaysIso(today, 2))] };
    await show();
    expect(names()).toEqual(["Villa 1"]);
    expect(button(/quiet/)).toBeUndefined();
  });

  it("links an empty day to the setup list, for who may do it, until it is done (171)", async () => {
    const facts = { profileSaved: false, villaReady: true, aiProblem: null, email: true, stripe: true, messagingImageSecret: true, icalSynced: true, ownCancellationPolicy: true, reviewsLink: true, mapsLink: true, paymentMethods: ["card"], notUsed: [], channelsReplied: { line: true, facebook: true, instagram: true, whatsapp: true }, channelsAi: {}, channelConfig: Object.fromEntries(["line", "facebook", "instagram", "whatsapp"].map((key) => [key, { configured: true, vars: {} }])) };
    const link = () => [...host.querySelectorAll('a[href="/admin/settings"]')].map((a) => a.textContent);
    localStorage.clear();
    mocks.queue = { waiting: 0, inProgress: 0 };
    mocks.reads["settings/settings:setupChecklist"] = facts;
    mocks.reads["services/admin:listSchedule"] = { appointments: [] };
    mocks.reads["pos/customerFollowUps:chaseDueCount"] = { count: 0, more: false };
    // A day with guests on it says nothing, and asks nothing.
    await show(boss());
    expect(link()).toEqual([]);
    expect(mocks.calls.some(([name]) => name === "settings/settings:setupChecklist")).toBe(false);
    mocks.reads["bookings/admin:listForAdmin"] = { complete: true, properties: [], bookings: [] };
    await show(staffAccessFor("manager"));
    expect(link()).toEqual([]);
    await show(boss());
    expect(link()).toEqual(["Finish setting up · 1 left"]);
    mocks.reads["settings/settings:setupChecklist"] = { ...facts, profileSaved: true };
    await show(boss());
    expect(link()).toEqual([]);
    expect(localStorage.getItem("setup-done")).toBe("1");
  });

  it("keeps a count of nothing in its place, quietly", async () => {
    mocks.reads["bookings/admin:listForAdmin"] = { complete: true, properties: [], bookings: [] };
    await show();
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving0");
    expect(linkCount("/admin/hotel?today=balanceDue")).toBe("Balance due—");
    expect(host.querySelector('a[href="/admin/hotel?today=arriving"] [data-count]')?.className).toContain("text-muted-foreground");
    // No rows, but the day's first stay can start there.
    expect(region("Arrivals")?.textContent).toBe("Arrivals 0New stay");
    expect(region("Owing")).toBeNull();
  });

  it("labels an upcoming spa appointment with its service length and add-ons", async () => {
    mocks.spaAddOns = [{ addOnId: "addon1", name: "Hot stones", minutes: 15, price: 40000 }];
    await show();
    expect(row("Spa", `/admin/staff/calendar?date=${today}&appointment=spaA`)).toContain("Massage 45 + Hot stones");
  });

  it("settles subscription updates when staff access changes after mount", async () => {
    await show(staffAccessFor("cashier"));
    await show();
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2");
    expect(linkCount("/admin/chats")).toBe("3 chats need you");
  });

  it.each(["hotel", "spa"] as const)("isolates an unavailable %s report", async (part) => {
    mocks.failHotel = part === "hotel";
    mocks.failSpa = part === "spa";
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/hotel?today=arriving")).toBe(part === "hotel" ? "ArrivingUnavailable" : "Arriving2");
    expect(host.textContent?.includes("Could not read the spa day.")).toBe(part === "spa");
    expect(region("Spa") === null).toBe(part === "spa");
    expect(linkCount("/admin/chats")).toBe("3 chats need you");
  });

  it.each([["hotel", "Hotel counts", "bookings/admin:listForAdmin"], ["spa", "Spa", "services/admin:listSchedule"]] as const)("asks a failed %s read again, without reloading", async (part, what, read) => {
    mocks.failHotel = part === "hotel";
    mocks.failSpa = part === "spa";
    await act(async () => root.render(createElement(AdminTodayView)));
    const retry = host.querySelector<HTMLButtonElement>(`button[aria-label="Try again: ${what}"]`)!;
    expect(retry.textContent).toBe("Try again");
    mocks.failHotel = mocks.failSpa = false;
    await tap(retry);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
    expect(mocks.dropped).toContain(read);
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2");
    expect(linkCount(spaHref)).toBe("Spa · 1 open");
    expect(host.querySelector('button[aria-label^="Try again"]')).toBeNull();
  });

  it("says which check failed among the waiting lines, keeps the others, and never says nothing waits", async () => {
    mocks.reads["bookings/payments/stripe:hostedPaymentIssues"] = new Error("down");
    mocks.queue = { waiting: 0, inProgress: 0 };
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(region("Waiting for you")!.textContent).toContain("Could not check Stripe payments.");
    expect(region("Waiting for you")!.textContent).not.toContain("Nothing is waiting");
    delete mocks.reads["bookings/payments/stripe:hostedPaymentIssues"];
    await tap(host.querySelector<HTMLButtonElement>('button[aria-label="Try again: Stripe payments"]')!);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
    expect(mocks.dropped).toContain("bookings/payments/stripe:hostedPaymentIssues");
  });

  it("does not say nothing is waiting when the stays could not be read", async () => {
    mocks.failHotel = true;
    mocks.queue = { waiting: 0, inProgress: 0 };
    mocks.reads["pos/customerFollowUps:chaseDueCount"] = { count: 0, more: false };
    await show();
    expect(region("Waiting for you")!.textContent).not.toContain("Nothing is waiting.");
    expect(button("Try again", region("Waiting for you")!).getAttribute("aria-label")).toBe("Try again: who did not arrive");
  });

  it("keeps what is urgent at the top, never behind Show all", async () => {
    const soon = addDaysIso(today, 20), side = { kind: "booking", key: "k", start: soon, end: addDaysIso(soon, 2), name: "Other" };
    mocks.sites = { clashes: [{ id: "clash1", villa: "Sea Villa", start: soon, end: addDaysIso(soon, 2), site: "agoda", others: [side] }], left: [], silent: [], news: [] };
    mocks.transfers = { count: 8, more: false, rows: Array.from({ length: 8 }, (_, n) => ({ checkId: `t${n}`, guestName: `G${n}`, villa: "V", amountMinor: 100, submittedAt: Date.now() - n * 60_000 })) };
    await show();
    expect(lines()[0]).toContain("two stays on the same nights");
    expect(button(/^Show all/, region("Waiting for you")!)).toBeTruthy();
  });

  it("asks a failed chat count again as a new read, since the menu's badge still holds the old one", async () => {
    mocks.queue = new Error("Count unavailable");
    await act(async () => root.render(createElement(AdminTodayView)));
    mocks.queue = { waiting: 3, inProgress: 0 };
    await tap(host.querySelector<HTMLButtonElement>('button[aria-label="Try again: chats"]')!);
    expect(mocks.calls).toContainEqual(["messaging/adminChat:queueCounts", { again: 1 }]);
    expect(linkCount("/admin/chats")).toBe("3 chats need you");
  });

  it("keeps Spa available without exposing Hotel or Chats to a manager outside the resort", async () => {
    await show(staffAccessFor("manager", undefined, [PHUKET]));
    for (const name of ["bookings/admin:listForAdmin", "messaging/adminChat:queueCounts", "notifications/admin:problems", "bookings/payments/stripe:hostedPaymentIssues", "bookings/calendar/siteStays:today"]) {
      expect(mocks.calls.some(([asked, args]) => asked === name && args !== "skip"), name).toBe(false);
    }
    expect(host.querySelector('a[href^="/admin/hotel"], a[href="/admin/chats"]')).toBeNull();
    expect(linkCount(spaHref)).toBe("Spa · 1 open");
  });

  it("puts what waits in one list: what waits too long, then the oldest deadline", async () => {
    const DAY = 86_400_000, start = resortMidnight(today);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start + 12 * 3_600_000);
    const row = (checkId: string, waited: number) => ({ checkId, guestName: "Mia", villa: "Sea Villa", amountMinor: 2_167_500, submittedAt: Date.now() - waited });
    mocks.transfers = { count: 5, more: false, rows: [row("c1", 4 * DAY), row("c2", 3_600_000)] };
    mocks.reads["notifications/admin:problems"] = { failed: [{ id: "job1", guestName: "Noor", message: "stay_confirmed", contactAt: start - 2 * DAY, tries: [], bookingId: "a" }], unsure: [], stuck: [], held: [], more: {}, paused: false };
    mocks.reads["bookings/payments/stripe:hostedPaymentIssues"] = { review: [{ id: "ev1", kind: "refund_failed", amountMinor: 90_000, currency: "THB", receivedAt: start - 3 * DAY, nextCheckAt: null, note: null }], waiting: [{ id: "ev2", nextCheckAt: Date.now() + DAY, receivedAt: start, amountMinor: null, currency: null }] };
    mocks.reads["services/admin:unclosedVisits"] = { count: 4, more: false, since: start - 5 * DAY, days: 60 };
    mocks.reads["marketing/touchpoints:todayLine"] = { referralsToDecide: 2, referralsCapped: false, couponsEnding: 0, couponsCapped: false };
    await show(staffAccessFor("owner"));
    expect(lines()).toEqual([
      "Check the bank: ฿21,675 from Mia, Sea Villawaiting 4 days",
      "4 visits not closed",
      "Stripe needs a look: ฿900Stay payment",
      expect.stringContaining("Message did not arrive: Noor"),
      "To chase: 3 due now",
      "3 chats need you",
    ]);
    // A long list folds.
    await tap(button(/^Show all 9$/));
    expect(lines().slice(6)).toEqual([expect.stringContaining("Check the bank"), "3 more transfers to check", "2 referrals to decide"]);
    expect(linkCount("/admin/transfers?check=c1")).toContain("Mia");
    expect(linkCount("/admin/transfers")).toBe("3 more transfers to check");
    expect(linkCount("/admin/hotel?message=job1")).toContain("Noor");
    expect(linkCount("/admin/hotel?stripe=ev1")).toContain("Stripe");
    expect(host.querySelector('a[href="/admin/hotel?stripe=ev2"]')).toBeNull();
    expect(host.querySelector('a[href="/admin/transfers?check=c1"] .text-destructive')).not.toBeNull();
    expect(host.querySelector('a[href="/admin/transfers?check=c2"] .text-destructive')).toBeNull();
  });

  it("says how many need cover and opens that day, asked after the spa's own line and never of somebody who can't see the spa", async () => {
    const DAY = 86_400_000, start = resortMidnight(today), asked = () => mocks.calls.filter(([name, args]) => name === "services/cover:needsCover" && args !== "skip");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start + 12 * 3_600_000);
    const row = (appointmentId: string, at: number) => ({ appointmentId, staffId: "s", start: at, until: at + 3_600_000 });
    // The one of this morning is over, so it is counted no more.
    mocks.reads["services/cover:needsCover"] = { more: false, rows: [row("a", start + 9 * 3_600_000), row("b", start + 15 * 3_600_000), row("c", start + DAY + 10 * 3_600_000)] };
    mocks.reads["services/admin:unclosedVisits"] = undefined;
    await show(staffAccessFor("owner"));
    expect(asked()).toEqual([]);
    mocks.reads["services/admin:unclosedVisits"] = { count: 0, more: false, since: null, days: 60 };
    await show(staffAccessFor("owner"));
    expect(asked()[0]).toEqual(["services/cover:needsCover", { today }]);
    expect(lines()[0]).toBe("2 need coverTherapist is off");
    expect(linkCount(`/admin/staff/calendar?date=${today}&cover=all`)).toContain("2 need cover");
    mocks.calls = [];
    await show(staffAccessFor("cashier"));
    expect(asked()).toEqual([]);
  });

  it("closes visits left open: Done picked only where paid, one Confirm, a changed one left out and named", async () => {
    const start = resortMidnight(today) - 86_400_000;
    const visit = (_id: string, status: string, paid: boolean) => ({ _id, start, guestName: _id, confirmationCode: "X", service: "Massage", status, revision: 7, paid });
    const rows = [visit("paid", "booked", true), visit("unpaid", "booked", false), visit("running", "in_service", true), visit("changed", "arrived", true)];
    mocks.reads["services/admin:unclosedVisits"] = { count: 4, more: false, since: start, days: 60, rows };
    mocks.refuse = new Set(["changed"]);
    await show();
    expect(mocks.calls.some(([name, args]) => name === "services/admin:unclosedVisits" && (args as { list?: boolean }).list)).toBe(false);
    await tap(button(/visits not closed/));
    await act(async () => { await vi.dynamicImportSettled(); });
    const group = (who: string) => host.querySelector(`[role="group"][aria-label="${who}"]`)!;
    const pressed = (who: string) => [...group(who).querySelectorAll('[aria-pressed="true"]')].map((one) => one.textContent);
    expect([pressed("paid"), pressed("unpaid"), pressed("running")]).toEqual([["Done"], [], ["Done"]]);
    expect(group("running").textContent).toBe("Done");
    expect(mocks.saved).toEqual([]);
    await tap(button("No-show", group("unpaid")));
    await tap(button("Confirm 4 visits"));
    const mark = (appointmentId: string, status: string) => ["services/commands/updateAppointmentStatus:updateAppointmentStatus", { appointmentId, status, expectedRevision: 7 }];
    expect(mocks.saved).toEqual([mark("paid", "completed"), mark("unpaid", "no_show"), mark("running", "completed")]);
    expect(region("Waiting for you")!.textContent).toContain("Left as they were: changed (This appointment changed since you opened it.)");
  });

  it("shows money only to people who see the company's money, and its receipts on a tap", async () => {
    mocks.reads["marketing/report:dayMoney"] = { day: today, in: 900_000, out: 25_000, otherCurrency: 0, partial: false, notCounted: 0,
      methods: [{ method: "cash", in: 200_000, out: 25_000 }, { method: "transfer", in: 700_000, out: 0 }],
      receipts: [{ id: "o1", kind: "order", label: "Guest", ref: "#12", in: 200_000, out: 25_000, methods: ["cash"] }, { id: "a", kind: "stay", label: "Noor", in: 700_000, out: 0, methods: ["transfer"] }] };
    await show(staffAccessFor("manager"));
    expect(region("Money taken")).toBeNull();
    expect(mocks.calls.some(([name, args]) => name === "marketing/report:dayMoney" && args !== "skip")).toBe(false);
    await show(boss());
    const money = region("Money taken")!;
    expect(money.textContent).toContain("In today ฿9,000 · refunds ฿250");
    expect(money.textContent).toContain("Cash ฿2,000 (−฿250)");
    expect(money.textContent).not.toContain("Not in it");
    await tap(button(/^In today/));
    expect(mocks.calls).toContainEqual(["marketing/report:dayMoney", { day: today, receipts: true }]);
    expect(linkCount("/admin/receipt/o1")).toContain("#12");
    expect(money.textContent).toContain("Not in it");
    await tap(button("Yesterday", money));
    expect(mocks.calls).toContainEqual(["marketing/report:dayMoney", { day: addDaysIso(today, -1), receipts: true }]);
    expect(money.textContent).toContain("In yesterday");
  });

  it("links a cashier directly to Checkout and the drawer's count, with no queries for other desks", async () => {
    await show(staffAccessFor("cashier"));
    expect(host.querySelectorAll("a")).toHaveLength(2);
    expect(linkCount("/admin/cash-count")).toBe("Count the drawer");
    expect(linkCount("/admin/checkout")).toBe("Open Checkout");
    expect(host.textContent).toContain("Use the navigation to open a workspace");
    expect(host.textContent).toContain("Nothing is waiting.");
    // A cashier answers guest transfers and pays out refunds; nothing else is asked.
    expect(new Set(mocks.calls.filter(([, args]) => args !== "skip").map(([name]) => name))).toEqual(new Set(["bookings/transferChecks:waiting", "pos/commands/returnItems:toPay"]));
  });

  it("names refunds to pay only when one is late or due within two days", async () => {
    const refund = (amount: number, days: number) => ({ returnId: `r${amount}`, orderId: "o", title: "Order", receiptNumber: 1, amount, methods: [], dueAt: Date.now() + days * 86_400_000 });
    mocks.refunds = [refund(50000, 9)];
    await show(staffAccessFor("cashier"));
    expect(linkCount("/admin/checkout?refunds=1")).toBeUndefined();
    mocks.refunds = [refund(240000, 1), refund(50000, 9)];
    await show(staffAccessFor("cashier"));
    expect(linkCount("/admin/checkout?refunds=1")).toContain("Refund to pay: ฿2,400 · Order");
  });

  it("heads Today with the weekday and date, as dates are shown elsewhere", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(resortMidnight("2026-12-23") + 9 * 3_600_000);
    await act(async () => root.render(createElement(AdminTodayView)));
    const heading = host.querySelector("time")!;
    expect(heading.parentElement?.textContent).toBe("Wed 23 Dec");
  });

  it("refreshes its appointment date and stay range across Bangkok midnight", async () => {
    const tomorrow = addDaysIso(today, 1);
    vi.useFakeTimers();
    vi.setSystemTime(resortMidnight(tomorrow) - 30_000);
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount(`/admin/staff/calendar?date=${today}&scope=open`)).toBeDefined();

    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(linkCount(`/admin/staff/calendar?date=${today}&scope=open`)).toBeUndefined();
    expect(linkCount(`/admin/staff/calendar?date=${tomorrow}&scope=open`)).toBeDefined();
    expect(host.querySelector("time")?.dateTime).toBe(tomorrow);
    expect(mocks.calls).toContainEqual(["services/admin:listSchedule", {
      from: resortMidnight(tomorrow), to: resortMidnight(addDaysIso(tomorrow, 1)), appointmentsOnly: true,
    }]);
    expect(mocks.calls).toContainEqual(["bookings/admin:listForAdmin", {
      from: addDaysIso(tomorrow, -7), to: addDaysIso(tomorrow, 1), bookingsOnly: true, includeRecordedStays: true,
    }]);
  });

  it("keeps a massage still going after midnight among the open ones until it ends", async () => {
    const midnight = resortMidnight(today);
    const massage = (id: string, from: number, to: number, status: string) => ({ _id: id, staffId: "s1", staffNameSnapshot: "Ploy", start: midnight + from * 60_000, end: midnight + to * 60_000, guestName: id, serviceNameSnapshot: "Massage", status });
    // Booked until 00:30, running over since 00:00, and one that was over before midnight.
    mocks.overnight = [massage("late", -30, 30, "booked"), massage("over", -60, 5, "in_service"), massage("done", -120, -60, "booked")];
    vi.useFakeTimers();
    vi.setSystemTime(midnight + 10 * 60_000);
    await act(async () => root.render(createElement(AdminTodayView)));
    const tile = () => linkCount(spaHref);
    expect(tile()).toBe("Spa · 3 open");
    expect(row("Spa", `/admin/staff/calendar?date=${today}&appointment=late`)).toContain("Since 23:30");
    expect(linkCount(`/admin/staff/calendar?date=${today}&appointment=late`)).toBe("23:30late");
    await act(async () => { vi.advanceTimersByTime(21 * 60_000); }); // 00:31, the screen left open
    expect(tile()).toBe("Spa · 2 open");
    expect(linkCount(`/admin/staff/calendar?date=${today}&appointment=late`)).toBeUndefined();
  });

  it("keeps last night’s guest arriving until 06:00 on a screen left open, then asks about them", async () => {
    mocks.late = [stay("late", addDaysIso(today, -1), addDaysIso(today, 2))];
    vi.useFakeTimers();
    vi.setSystemTime(resortMidnight(today) + 10 * 60_000);
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving3");
    expect(linkCount("/admin/hotel?today=notArrived")).toBeUndefined();
    expect(linkCount("/admin/hotel?booking=a")).not.toContain("Due yesterday");
    expect(region("Arrivals")!.textContent).toContain("late");
    await act(async () => { vi.advanceTimersByTime(6 * 3_600_000 - 11 * 60_000); }); // 05:59
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving3");
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2");
    expect(linkCount("/admin/hotel?today=notArrived")).toContain("Did not arrive: late");
  });

  it("marks last night’s guest Due yesterday in the arriving list", async () => {
    mocks.late = [stay("late", addDaysIso(today, -1), addDaysIso(today, 2))];
    mocks.search = "today=arriving";
    vi.useFakeTimers();
    vi.setSystemTime(resortMidnight(today) + 10 * 60_000);
    await act(async () => root.render(createElement(TodayStrip, { villaName: () => "Villa", say: () => {}, onOpen: () => {} })));
    expect([...host.querySelectorAll("#today-list li")].map(row => row.textContent).find(text => text?.includes("late"))).toContain("Due yesterday");
  });

  it("labels partial counts at the desk link and in the linked Hotel group", async () => {
    mocks.complete = false;
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2+");
    expect(region("Hotel")!.textContent).toContain("could not be loaded");
    mocks.search = "today=arriving";
    await act(async () => root.render(createElement(TodayStrip, { villaName: () => "Villa", say: () => {}, onOpen: () => {} })));
    expect(host.querySelector('button[aria-expanded="true"]')?.textContent).toContain("Partial");
  });

  it("distinguishes loading from a verified empty chat queue", async () => {
    mocks.queue = undefined;
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(region("Waiting for you")!.textContent).toContain("Loading");
    expect(region("Waiting for you")!.textContent).not.toContain("Nothing is waiting");
    mocks.queue = { waiting: 0, inProgress: 0 };
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(host.querySelector('a[href="/admin/chats"]')).toBeNull();
  });

  it("links company-wide staff to a linked guest's customer profile; managers get no customer reads", async () => {
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/customers/cust_a")).toBe("View customer");
    // The earned tier sits beside the name (no VIP word).
    expect(host.querySelector('a[href="/admin/customers/cust_a"]')?.closest("li")?.querySelector('[title="Gold tier"]')?.textContent).toBe("Gold");
    // Asked for the day, beside the stays; only a stay that answer leaves out is asked about by its id.
    expect(mocks.calls.filter(([name]) => name === "bookings/guestLinks:arrivalCustomers").at(-1)?.[1]).toEqual({ from: lateArrivalDay(), to: today });
    expect(mocks.calls.filter(([name, args]) => name === "bookings/guestLinks:todayCustomerLinks" && args !== "skip").at(-1)?.[1]).toEqual({ bookingIds: ["b"] });
    mocks.search = "today=arriving";
    await act(async () => root.render(createElement(TodayStrip, { villaName: () => "Villa", say: () => {}, onOpen: () => {} })));
    expect(host.querySelectorAll('a[href="/admin/customers/cust_a"]')).toHaveLength(1);
    await act(async () => root.unmount());
    root = createRoot(host);
    mocks.calls = [];
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(AdminTodayView))));
    expect(mocks.calls.some(([name, args]) => name.startsWith("bookings/guestLinks") && args !== "skip")).toBe(false);
    expect(host.querySelector('a[href^="/admin/customers/"]')).toBeNull();
  });

  it("links company-wide staff to To chase with today's due count, on Today and in Hotel's strip; managers get no count read", async () => {
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/customers?view=chase&filter=dueNow")).toBe("To chase: 3 due now");
    expect(mocks.calls.filter(([name]) => name === "pos/customerFollowUps:chaseDueCount").at(-1)?.[1]).toEqual({ today });
    await act(async () => root.render(createElement(TodayStrip, { villaName: () => "Villa", say: () => {}, onOpen: () => {} })));
    expect(linkCount("/admin/customers?view=chase&filter=dueNow")).toBe("To chase: 3 due now");
    await act(async () => root.unmount());
    root = createRoot(host);
    mocks.calls = [];
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(AdminTodayView))));
    expect(mocks.calls.some(([name, args]) => name === "pos/customerFollowUps:chaseDueCount" && args !== "skip")).toBe(false);
    expect(host.querySelector('a[href="/admin/customers?view=chase&filter=dueNow"]')).toBeNull();
  });

  it("asks about a guest who never came from the next morning, apart from those in house (197)", async () => {
    // Until 06:00 a guest of yesterday can still be on the way (lateArrivalDay), so not at the hour this test happens to run.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(resortMidnight(today) + 12 * 3_600_000);
    const missed = { ...stay("d", addDaysIso(today, -1), addDaysIso(today, 2)), revision: 4 };
    const strip = () => createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(TodayStrip, { villaName: () => "Villa", say: () => {}, onOpen: () => {} }));
    const tiles = () => [...host.querySelectorAll('button[aria-controls="today-list"]')].map((tile) => tile.textContent);
    await act(async () => root.render(strip()));
    expect(tiles()).toEqual(["Arriving2", "Leaving1", "In house1", expect.stringContaining("Balance due")]);

    mocks.late = [missed];
    mocks.search = "today=notArrived";
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(AdminTodayView))));
    expect(linkCount("/admin/hotel?today=notArrived")).toContain("Did not arrive: d");
    expect(linkCount("/admin/hotel?today=inHouse")).toBe("In house1");
    await act(async () => root.render(strip()));
    expect(tiles()).toEqual(["Did not arrive1", "Arriving2", "Leaving1", "In house1", expect.stringContaining("Balance due")]);
    const pressed = [...host.querySelectorAll("#today-list button")].filter((button) => /Still coming|Cancel as no-show/.test(button.textContent ?? ""));
    expect(pressed.map((button) => button.textContent)).toEqual(["Still coming", "Cancel as no-show"]);
    await act(async () => (pressed[0] as HTMLElement).click());
    expect(mocks.saved).toEqual([["bookings/commands/updateBooking:stillComing", { bookingId: "d", expectedRevision: 4 }]]);

    // Once the stay is over it is a departure to settle, in that list only: check it out, or a no-show.
    mocks.late = [{ ...missed, checkIn: addDaysIso(today, -4), checkOut: addDaysIso(today, -2) }];
    mocks.search = "today=leaving";
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(strip()));
    expect(tiles()).toEqual(["Arriving2", "Leaving2", "In house1", expect.stringContaining("Balance due")]);
    expect([...host.querySelectorAll("#today-list button")].map((button) => button.textContent).filter((text) => /Still coming|Record check-out|Cancel as no-show/.test(text ?? ""))).toEqual(["Record check-out", "Cancel as no-show"]);

    // Said to be coming today: they are expected with today's arrivals.
    mocks.late = [{ ...missed, stillComingOn: lateArrivalDay() }];
    mocks.search = "";
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(strip()));
    expect(tiles()).toEqual(["Arriving3", "Leaving1", "In house1", expect.stringContaining("Balance due")]);
  });

  it("opens Hotel's Today strip on the linked group", async () => {
    mocks.search = "today=arriving";
    await act(async () => root.render(createElement(TodayStrip, { villaName: () => "Villa", say: () => {}, onOpen: () => {} })));
    expect(host.querySelector('button[aria-expanded="true"]')?.textContent).toContain("Arriving");
  });
});

describe("other booking sites on Today", () => {
  const section = () => region("Waiting for you")!;
  /** A line about another site opens right here. */
  const open = (text: RegExp) => tap(button(text, section()));
  const load = async (sites: unknown, access = staffAccessFor("manager")) => {
    mocks.sites = sites;
    await act(async () => root.render(createElement(StaffAccessProvider, { access }, createElement(AdminTodayView))));
  };
  const none = { clashes: [], left: [], silent: [], news: [] };
  const press = (text: string) => act(async () => [...section()!.querySelectorAll("button")].find((one) => one.textContent === text)!.click());
  const airbnb = { id: "stay-1", site: "airbnb", start: addDaysIso(today, 3), end: addDaysIso(today, 6), villa: "Villa Fern", link: "https://www.airbnb.com/hosting/reservations/details/HMTEST" };

  it("shows nothing when there is nothing to say, and asks nothing outside the resort", async () => {
    await load(none);
    expect(section().textContent).not.toContain("booking site");
    mocks.calls = [];
    await load({ ...none, news: [{ ...airbnb, what: "new" }] }, staffAccessFor("manager", undefined, [PHUKET]));
    expect(host.textContent).not.toContain("booking site");
    expect(mocks.calls.some(([name, args]) => name === "bookings/calendar/siteStays:today" && args !== "skip")).toBe(false);
  });

  it("shows two stays on the same nights with a way to both, until someone says it is fine", async () => {
    await load({ ...none, clashes: [{ ...airbnb, others: [{ key: "b x", kind: "booking", bookingId: "b", name: "Mina Sol", pending: false, start: addDaysIso(today, 5), end: addDaysIso(today, 8) }] }] });
    expect(lines()).toContainEqual(expect.stringContaining("Villa Fern: two stays on the same nights"));
    await open(/two stays on the same nights/);
    expect(section()!.querySelector('a[href="/admin/hotel?booking=b"]')?.textContent).toBe("Mina Sol");
    expect(section()!.querySelector(`a[href="${airbnb.link}"]`)?.textContent).toBe("Open on Airbnb");
    await press("Not a problem");
    expect(mocks.saved).toEqual([["bookings/calendar/siteStays:allowOverlap", { stayId: "stay-1", others: ["b x"] }]]);
  });

  it("says when a calendar suddenly lists nothing, and that the nights are still closed", async () => {
    const left = { ...airbnb, sourceId: "source-1", propertyId: "villa-1" };
    await load({ ...none, left: [{ ...left, keeps: "waits" }, { ...left, id: "stay-2", keeps: "waits" }] });
    expect(lines()).toContainEqual(expect.stringContaining("Villa Fern: Airbnb dropped 2 stays"));
    await open(/dropped 2 stays/);
    expect(section()!.textContent).toContain("after about 6 hours");
    await press("Open the nights");
    expect(mocks.saved).toEqual([["bookings/calendar/siteStays:openStays", { stayIds: ["stay-1", "stay-2"], onlyLeft: true }]]);
    await load({ ...none, left: [{ ...left, keeps: "all" }] });
    await open(/dropped a stay/);
    expect(section()!.textContent).toContain("stay closed until you open them");
    expect(section()!.textContent).not.toContain("by themselves");
  });

  it("asks whether a guest is there once only tonight is still closed", async () => {
    await load({ ...none, left: [{ ...airbnb, sourceId: "source-1", propertyId: "villa-1", keeps: "tonight" }] });
    await open(/dropped a stay/);
    expect(section()!.textContent).toContain("Only tonight is still closed");
    await press("Guest is there");
    expect(mocks.saved).toEqual([["bookings/calendar/siteStays:guestStays", { stayId: "stay-1", reason: "Airbnb guest" }]]);
  });

  it("opens Calendar links at the villa it names, and shows no button to someone who may not use it", async () => {
    const desk = { ...staffAccessFor("cashier", undefined), ownList: true as const, customerPermissions: ["note" as const], companyScope: true };
    const access = { ...desk, capabilities: { ...desk.capabilities, bookings: true, operations: true } };
    await load({
      ...none, news: [{ ...airbnb, what: "new" }], left: [{ ...airbnb, id: "stay-2", sourceId: "source-1", propertyId: "villa-1", keeps: "waits" }],
      silent: [{ id: "source-2", site: "agoda", propertyId: "villa-2", villa: "Villa Moss", since: null }]
    }, access);
    expect(linkCount("/admin/hotel?panel=ota-calendars&villa=villa-2")).toContain("we can’t read Agoda");
    await open(/dropped a stay/);
    await open(/on other booking sites/);
    expect([...section().querySelectorAll("li button")].map((one) => one.textContent).filter((text) => /Open the nights|Done|name/.test(text ?? ""))).toEqual([]);
  });

  it("tells of new and moved bookings three at a time, each done by one tap", async () => {
    const news = [1, 2, 3, 4].map((n) => ({ ...airbnb, id: `stay-${n}`, what: n === 1 ? "moved" : "new", ...(n === 1 ? { was: { start: addDaysIso(today, 1), end: addDaysIso(today, 4) } } : {}) }));
    await load({ ...none, news });
    await open(/4 changes on other booking sites/);
    const rows = () => section().querySelectorAll("li li");
    expect(rows()).toHaveLength(3);
    expect(section()!.textContent).toContain("moved to");
    await press("Done");
    expect(mocks.saved).toEqual([["bookings/calendar/siteStays:seen", { stayIds: ["stay-1"] }]]);
    await press("Show 1 more");
    expect(rows()).toHaveLength(4);
    await press("Done with all");
    expect(mocks.saved[1]).toEqual(["bookings/calendar/siteStays:seen", { stayIds: ["stay-1", "stay-2", "stay-3", "stay-4"] }]);
  });
});

describe("what is left of the month before", () => {
  const LEFT = "marketing/monthEnd:left";
  const row = (key: string, left = 0, more = {}) => ({ key, left, more: false, ...more });
  const asked = () => mocks.calls.filter(([name, args]) => name === LEFT && args !== "skip");
  let idle: (() => void) | undefined;
  const on = async (day: string, access = staffAccessFor("owner")) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${day}T09:00:00+07:00`) });
    vi.stubGlobal("requestIdleCallback", (run: () => void) => { idle = run; return 1; });
    vi.stubGlobal("cancelIdleCallback", () => { idle = undefined; });
    idle = undefined;
    await show(access);
  };
  const settle = () => act(async () => idle?.());

  it("is asked for the owner once the rest of the page is there, and opens its rows on a tap", async () => {
    mocks.reads[LEFT] = [row("visits", 1, { at: "2026-12-28" }), row("bills", 2, { at: "bill1" }), row("payClosed"), row("payPaid", 1), row("costs", 100, { more: true })];
    mocks.reads["bookings/admin:listForAdmin"] = undefined;
    await on("2027-01-01");
    expect(idle).toBeUndefined();
    mocks.reads["bookings/admin:listForAdmin"] = { complete: true, properties: [], bookings: [] };
    await show(staffAccessFor("owner"));
    expect(asked()).toEqual([]);
    await settle();
    expect(asked()[0]).toEqual([LEFT, { month: "2026-12" }]);
    const month = region("Left of December")!;
    expect(month.querySelectorAll("a")).toHaveLength(0);
    await tap(button("December: 4 things left", month));
    expect([...month.querySelectorAll("a")].map((one) => [one.textContent, one.getAttribute("href")])).toEqual([
      ["1 visit still open", "/admin/staff/calendar?date=2026-12-28&scope=open"], ["2 bills not paid", "/admin/checkout?order=bill1"],
      ["Staff pay not marked as paid", "/admin/staff/pay?month=2026-12"], ["100+ items without a cost", "/admin/stock/valuation?view=needs-cost&scope=all"],
    ]);
    expect(month.textContent).not.toContain("Staff pay closed");
    await tap(button("1 done", month));
    expect(month.textContent).toContain("Staff pay closed");
  });

  it("stays away when everything is done, and after the 20th", async () => {
    mocks.reads[LEFT] = [row("visits"), row("bills")];
    await on("2027-01-20");
    await settle();
    expect(asked()).not.toEqual([]);
    expect(region("Left of December")).toBeNull();
    mocks.calls = [];
    await act(async () => root.render(null));
    await on("2027-01-21");
    await settle();
    expect(asked()).toEqual([]);
  });

  it.each(["manager", "cashier"] as const)("asks nothing more for a %s", async (role) => {
    await on("2027-01-01", staffAccessFor(role));
    await settle();
    expect(mocks.calls.filter(([name]) => name === LEFT)).toEqual([]);
  });

  it("says when it could not be read, and asks again", async () => {
    mocks.reads[LEFT] = new Error("down");
    await on("2027-01-02");
    await settle();
    expect(host.textContent).toContain("Could not check what is left of December.");
    mocks.reads[LEFT] = [row("bills", 1)];
    await tap(host.querySelector<HTMLButtonElement>('button[aria-label="Try again: December"]')!);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
    expect(button("December: 1 thing left")).toBeTruthy();
  });
});

