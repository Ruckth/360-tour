// @vitest-environment happy-dom
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { lateArrivalDay, resortMidnight } from "convex/shared/time";
import { serverTodayIso } from "@/components/admin/admin-bookings-shared";
import { addDaysIso } from "@/lib/booking/dates";

const mocks = vi.hoisted(() => ({ calls: [] as [string, unknown][], search: "", queue: { waiting: 3, inProgress: 0 } as unknown, complete: true, failHotel: false, failSpa: false, spaAddOns: undefined as unknown, late: [] as object[], overnight: [] as object[], refunds: [] as object[], sites: undefined as unknown, transfers: undefined as unknown, saved: [] as [string, unknown][], dropped: [] as string[] }));
const today = serverTodayIso();
const stay = (id: string, checkIn: string, checkOut: string, owed = 0) => ({ _id: id, guestName: id, checkIn, checkOut, status: "confirmed", villaDue: owed, spaDue: 0, currency: "THB" });
function readMock(name: string, args: unknown) {
  mocks.calls.push([name, args]);
  if (args === "skip") return undefined;
  if (name === "bookings/admin:listForAdmin") return mocks.failHotel ? new Error("Hotel unavailable") : { complete: mocks.complete, bookings: [stay("a", today, addDaysIso(today, 2)), stay("b", today, addDaysIso(today, 1), 500), { ...stay("c", addDaysIso(today, -2), today), stayStatus: "checked_in" }, ...mocks.late] };
  if (name === "services/admin:listSchedule") {
    const start = resortMidnight(today);
    return mocks.failSpa ? new Error("Spa unavailable") : { appointments: [{ _id: "spaA", start: start + 82_800_000, end: start + 86_400_000, guestName: "Spa guest", serviceNameSnapshot: "Massage", status: "booked", ...(mocks.spaAddOns ? { serviceDurationMin: 45, addOns: mocks.spaAddOns } : {}) }, { start: start + 7_200_000, status: "cancelled" }, { start: start - 3_600_000, status: "booked" }, ...mocks.overnight] };
  }
  if (name === "messaging/adminChat:queueCounts") return mocks.queue;
  if (name === "bookings/transferChecks:waiting") return mocks.transfers;
  if (name === "bookings/calendar/siteStays:today") return mocks.sites;
  if (name === "pos/customerFollowUps:chaseDueCount") return { count: 3, more: false };
  if (name === "pos/commands/returnItems:toPay") return { rows: mocks.refunds, more: false };
  if (name === "bookings/guestLinks:arrivalCustomers") return [{ bookingId: "a", customerId: "cust_a", tier: "gold" }, { bookingId: "c", customerId: null, tier: null }];
  if (name === "bookings/guestLinks:todayCustomerLinks") return (args as { bookingIds: string[] }).bookingIds.includes("a") ? [{ bookingId: "a", customerId: "cust_a", tier: "gold" }] : [];
  return undefined;
}
vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("convex/react", () => ({
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) => async (args: unknown) => { mocks.saved.push([getFunctionName(reference), args]); },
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

describe("Today home (D01)", () => {
  it("gives a manager today's counts, each linking to its own list", async () => {
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(AdminTodayView))));
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2");
    expect(linkCount("/admin/hotel?today=leaving")).toBe("Leaving1");
    expect(linkCount("/admin/hotel?today=balanceDue")).toBe("Balance due1฿5");
    expect(linkCount(`/admin/staff/calendar?date=${today}&scope=open`)).toBe("Open appointments1");
    expect(linkCount("/admin/chats")).toBe("Needs you3");
    expect(linkCount("/admin/hotel?booking=b")).toContain("due");
    expect(linkCount(`/admin/staff/calendar?date=${today}&appointment=spaA`)).toContain("Massage");
    expect(linkCount("/admin/checkout")).toBe("Open Checkout");
  });

  it("labels an upcoming spa appointment with its service length and add-ons", async () => {
    mocks.spaAddOns = [{ addOnId: "addon1", name: "Hot stones", minutes: 15, price: 40000 }];
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(AdminTodayView))));
    expect(linkCount(`/admin/staff/calendar?date=${today}&appointment=spaA`)).toContain("Massage 45 + Hot stones");
  });

  it("settles subscription updates when staff access changes after mount", async () => {
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("cashier") }, createElement(AdminTodayView))));
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(AdminTodayView))));
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2");
    expect(linkCount("/admin/chats")).toBe("Needs you3");
  });

  it("keeps Hotel and Spa summaries when the chat count fails", async () => {
    mocks.queue = new Error("Count unavailable");
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/chats")).toBe("Open chat queueCount unavailable");
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2");
    expect(linkCount(`/admin/staff/calendar?date=${today}&scope=open`)).toBe("Open appointments1");
  });

  it.each(["hotel", "spa"] as const)("isolates an unavailable %s report", async (tile) => {
    mocks.failHotel = tile === "hotel";
    mocks.failSpa = tile === "spa";
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/hotel?today=arriving")).toBe(tile === "hotel" ? "ArrivingCount unavailable" : "Arriving2");
    expect(linkCount(`/admin/staff/calendar?date=${today}&scope=open`)).toBe(tile === "spa" ? "Open appointmentsCount unavailable" : "Open appointments1");
    expect(linkCount("/admin/chats")).toBe("Needs you3");
  });

  it.each([["hotel", "Hotel counts", "bookings/admin:listForAdmin"], ["spa", "Spa count", "services/admin:listSchedule"]] as const)("asks a failed %s read again from its tile, without reloading", async (tile, what, read) => {
    mocks.failHotel = tile === "hotel";
    mocks.failSpa = tile === "spa";
    await act(async () => root.render(createElement(AdminTodayView)));
    const retry = host.querySelector<HTMLButtonElement>(`button[aria-label="Try again: ${what}"]`)!;
    expect(retry.textContent).toBe("Try again");
    mocks.failHotel = mocks.failSpa = false;
    await act(async () => retry.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
    expect(mocks.dropped).toContain(read);
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2");
    expect(linkCount(`/admin/staff/calendar?date=${today}&scope=open`)).toBe("Open appointments1");
    expect(host.querySelector('button[aria-label^="Try again"]')).toBeNull();
    // Focus stays on the tile, not on the page.
    expect(document.activeElement?.getAttribute("href")).toContain(tile === "hotel" ? "/admin/hotel" : "/admin/staff/calendar");
  });

  it("asks a failed chat count again as a new read, since the menu's badge still holds the old one", async () => {
    mocks.queue = new Error("Count unavailable");
    await act(async () => root.render(createElement(AdminTodayView)));
    mocks.queue = { waiting: 3, inProgress: 0 };
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Try again: Chats count"]')!.click());
    expect(mocks.calls).toContainEqual(["messaging/adminChat:queueCounts", { again: 1 }]);
    expect(linkCount("/admin/chats")).toBe("Needs you3");
  });

  it("keeps Spa available without exposing Hotel or Chats to a manager outside the resort", async () => {
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager", undefined, [PHUKET]) }, createElement(AdminTodayView))));
    expect(mocks.calls.some(([name]) => name === "bookings/admin:listForAdmin")).toBe(false);
    expect(mocks.calls.some(([name]) => name === "messaging/adminChat:queueCounts")).toBe(false);
    expect(host.querySelector('a[href^="/admin/hotel"], a[href="/admin/chats"]')).toBeNull();
    expect(linkCount(`/admin/staff/calendar?date=${today}&scope=open`)).toBe("Open appointments1");
  });

  it("keeps every desk count on a phone-height grid and widens a lone desk", async () => {
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(AdminTodayView))));
    const tile = (name: string) => host.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;
    // Hotel's four counts share one row (2×2 on phones); Spa and Chats sit side by side.
    expect(tile("Hotel").className).toContain("col-span-2");
    // Hotel leads in reading and focus order so Chats and Spa pair up on the next row.
    const order = [...host.querySelectorAll("section[aria-label]")].map((section) => section.getAttribute("aria-label"));
    expect(order.slice(0, 3)).toEqual(["Hotel", "Chats", "Spa"]);
    expect(tile("Hotel").querySelector(".grid-cols-2")?.querySelectorAll("a")).toHaveLength(4);
    expect(tile("Spa").className).not.toContain("col-span-2");
    expect(tile("Chats").className).not.toContain("col-span-2");
    expect(host.querySelector('a[href="/admin/chats"] [role="status"]')?.className).toContain("text-2xl");

    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager", undefined, [PHUKET]) }, createElement(AdminTodayView))));
    expect(tile("Spa").className).toContain("col-span-2");
  });

  it("keeps an unavailable count as readable text instead of a large figure", async () => {
    mocks.failSpa = true;
    await act(async () => root.render(createElement(AdminTodayView)));
    const count = host.querySelector(`a[href="/admin/staff/calendar?date=${today}&scope=open"] [role="status"]`);
    expect(count?.textContent).toBe("Count unavailable");
    expect(count?.className).toContain("text-sm");
  });

  it("lists sent transfers nobody answered, each opening its own check, with how long it waited", async () => {
    const DAY = 86_400_000;
    const row = (checkId: string, waited: number) => ({ checkId, guestName: "Mia", villa: "Sea Villa", amountMinor: 2_167_500, submittedAt: Date.now() - waited });
    mocks.transfers = { count: 5, more: false, rows: [row("c1", 2 * DAY), row("c2", 2 * 3_600_000), row("c3", 60_000)] };
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("cashier") }, createElement(AdminTodayView))));
    expect(linkCount("/admin/transfers?check=c1")).toBe("Check the bank: ฿21,675 from Mia, Sea Villawaiting 2 days");
    expect(linkCount("/admin/transfers?check=c2")).toContain("waiting 2 hours");
    expect(host.querySelector('a[href="/admin/transfers?check=c1"]')!.className).toContain("destructive");
    expect(host.querySelector('a[href="/admin/transfers?check=c2"]')!.className).not.toContain("destructive");
    expect(linkCount("/admin/transfers")).toBe("2 more to check");
  });

  it("links a cashier directly to Checkout with no queries for other desks", async () => {
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("cashier") }, createElement(AdminTodayView))));
    expect(host.querySelectorAll("a")).toHaveLength(1);
    expect(linkCount("/admin/checkout")).toBe("Open Checkout");
    expect(host.textContent).toContain("Use the navigation to open a workspace");
    // A cashier answers guest transfers and pays out refunds; nothing else is asked.
    expect(new Set(mocks.calls.map(([name]) => name))).toEqual(new Set(["bookings/transferChecks:waiting", "pos/commands/returnItems:toPay"]));
  });

  it("names refunds to pay only when one is late or due within two days", async () => {
    const refund = (amount: number, days: number) => ({ returnId: `r${amount}`, orderId: "o", title: "Order", receiptNumber: 1, amount, methods: [], dueAt: Date.now() + days * 86_400_000 });
    mocks.refunds = [refund(50000, 9)];
    const cashier = () => createElement(StaffAccessProvider, { access: staffAccessFor("cashier") }, createElement(AdminTodayView));
    await act(async () => root.render(cashier()));
    expect(linkCount("/admin/checkout?refunds=1")).toBeUndefined();
    mocks.refunds = [refund(240000, 1), refund(50000, 9)];
    await act(async () => root.render(cashier()));
    expect(linkCount("/admin/checkout?refunds=1")).toBe("Refunds to pay: 1 · ฿2,400");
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

  it("keeps a massage still going after midnight on the Spa tile until it ends", async () => {
    const midnight = resortMidnight(today);
    const massage = (id: string, from: number, to: number, status: string) => ({ _id: id, start: midnight + from * 60_000, end: midnight + to * 60_000, guestName: id, serviceNameSnapshot: "Massage", status });
    // Booked until 00:30, running over since 00:00, and one that was over before midnight.
    mocks.overnight = [massage("late", -30, 30, "booked"), massage("over", -60, 5, "in_service"), massage("done", -120, -60, "booked")];
    vi.useFakeTimers();
    vi.setSystemTime(midnight + 10 * 60_000);
    await act(async () => root.render(createElement(AdminTodayView)));
    const tile = () => linkCount(`/admin/staff/calendar?date=${today}&scope=open`);
    expect(tile()).toBe("Open appointments3");
    expect(linkCount(`/admin/staff/calendar?date=${today}&appointment=late`)).toContain("Since 23:30");
    await act(async () => { vi.advanceTimersByTime(21 * 60_000); }); // 00:31, the screen left open
    expect(tile()).toBe("Open appointments2");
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
    expect(host.textContent).not.toContain("Due yesterday"); // only the first two arrivals are named here
    await act(async () => { vi.advanceTimersByTime(6 * 3_600_000 - 11 * 60_000); }); // 05:59
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving3");
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2");
    expect(linkCount("/admin/hotel?today=notArrived")).toBe("Did not arrive1");
  });

  it("marks last night’s guest Due yesterday in the arriving list", async () => {
    mocks.late = [stay("late", addDaysIso(today, -1), addDaysIso(today, 2))];
    mocks.search = "today=arriving";
    vi.useFakeTimers();
    vi.setSystemTime(resortMidnight(today) + 10 * 60_000);
    await act(async () => root.render(createElement(TodayStrip, { villaName: () => "Villa", onOpen: () => {} })));
    expect([...host.querySelectorAll("#today-list li")].map(row => row.textContent).find(text => text?.includes("late"))).toContain("Due yesterday");
  });

  it("labels partial counts at the desk link and in the linked Hotel group", async () => {
    mocks.complete = false;
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/hotel?today=arriving")).toBe("Arriving2 (partial)");
    mocks.search = "today=arriving";
    await act(async () => root.render(createElement(TodayStrip, { villaName: () => "Villa", onOpen: () => {} })));
    expect(host.querySelector('button[aria-expanded="true"]')?.textContent).toContain("Partial");
  });

  it("distinguishes loading from a verified empty chat queue", async () => {
    mocks.queue = undefined;
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/chats")).toBe("Needs youLoading count");
    mocks.queue = { waiting: 0, inProgress: 0 };
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/chats")).toBe("Needs you0");
  });

  it("links company-wide staff to a linked guest's customer profile; managers get no customer reads", async () => {
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/customers/cust_a")).toBe("View customer");
    // The earned tier sits beside the link (no VIP word).
    expect(host.querySelector('a[href="/admin/customers/cust_a"]')?.parentElement?.querySelector('[title="Gold tier"]')?.textContent).toBe("Gold");
    // Asked for the day, beside the stays; only a stay that answer leaves out is asked about by its id.
    expect(mocks.calls.filter(([name]) => name === "bookings/guestLinks:arrivalCustomers").at(-1)?.[1]).toEqual({ from: lateArrivalDay(), to: today });
    expect(mocks.calls.filter(([name]) => name === "bookings/guestLinks:todayCustomerLinks").at(-1)?.[1]).toEqual({ bookingIds: ["b"] });
    mocks.search = "today=arriving";
    await act(async () => root.render(createElement(TodayStrip, { villaName: () => "Villa", onOpen: () => {} })));
    expect(host.querySelectorAll('a[href="/admin/customers/cust_a"]')).toHaveLength(1);
    await act(async () => root.unmount());
    root = createRoot(host);
    mocks.calls = [];
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(AdminTodayView))));
    expect(mocks.calls.some(([name]) => name.startsWith("bookings/guestLinks"))).toBe(false);
    expect(host.querySelector('a[href^="/admin/customers/"]')).toBeNull();
  });

  it("links company-wide staff to To chase with today's due count, on Today and in Hotel's strip; managers get no count read", async () => {
    await act(async () => root.render(createElement(AdminTodayView)));
    expect(linkCount("/admin/customers?view=chase&filter=dueNow")).toBe("To chase: 3 due now");
    expect(mocks.calls.filter(([name]) => name === "pos/customerFollowUps:chaseDueCount").at(-1)?.[1]).toEqual({ today });
    await act(async () => root.render(createElement(TodayStrip, { villaName: () => "Villa", onOpen: () => {} })));
    expect(linkCount("/admin/customers?view=chase&filter=dueNow")).toBe("To chase: 3 due now");
    await act(async () => root.unmount());
    root = createRoot(host);
    mocks.calls = [];
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(AdminTodayView))));
    expect(mocks.calls.some(([name]) => name === "pos/customerFollowUps:chaseDueCount")).toBe(false);
    expect(host.querySelector('a[href="/admin/customers?view=chase&filter=dueNow"]')).toBeNull();
  });

  it("asks about a guest who never came from the next morning, apart from those in house (197)", async () => {
    // Until 06:00 a guest of yesterday can still be on the way (lateArrivalDay), so not at the hour this test happens to run.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(resortMidnight(today) + 12 * 3_600_000);
    const missed = { ...stay("d", addDaysIso(today, -1), addDaysIso(today, 2)), revision: 4 };
    const strip = () => createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(TodayStrip, { villaName: () => "Villa", onOpen: () => {} }));
    const tiles = () => [...host.querySelectorAll('button[aria-controls="today-list"]')].map((tile) => tile.textContent);
    await act(async () => root.render(strip()));
    expect(tiles()).toEqual(["Arriving2", "Leaving1", "In house1", expect.stringContaining("Balance due")]);

    mocks.late = [missed];
    mocks.search = "today=notArrived";
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(AdminTodayView))));
    expect(linkCount("/admin/hotel?today=notArrived")).toBe("Did not arrive1");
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
    await act(async () => root.render(createElement(TodayStrip, { villaName: () => "Villa", onOpen: () => {} })));
    expect(host.querySelector('button[aria-expanded="true"]')?.textContent).toContain("Arriving");
  });
});

describe("other booking sites on Today", () => {
  const section = () => host.querySelector<HTMLElement>('section[aria-label="Other booking sites"]');
  const show = async (sites: unknown, access = staffAccessFor("manager")) => {
    mocks.sites = sites;
    await act(async () => root.render(createElement(StaffAccessProvider, { access }, createElement(AdminTodayView))));
  };
  const none = { clashes: [], left: [], silent: [], news: [] };
  const press = (text: string) => act(async () => [...section()!.querySelectorAll("button")].find((one) => one.textContent === text)!.click());
  const airbnb = { id: "stay-1", site: "airbnb", start: addDaysIso(today, 3), end: addDaysIso(today, 6), villa: "Villa Fern", link: "https://www.airbnb.com/hosting/reservations/details/HMTEST" };

  it("shows nothing when there is nothing to say, and asks nothing outside the resort", async () => {
    await show(none);
    expect(section()).toBeNull();
    mocks.calls = [];
    await show({ ...none, news: [{ ...airbnb, what: "new" }] }, staffAccessFor("manager", undefined, [PHUKET]));
    expect(section()).toBeNull();
    expect(mocks.calls.some(([name]) => name === "bookings/calendar/siteStays:today")).toBe(false);
  });

  it("shows two stays on the same nights with a way to both, until someone says it is fine", async () => {
    await show({ ...none, clashes: [{ ...airbnb, others: [{ key: "b x", kind: "booking", bookingId: "b", name: "Mina Sol", pending: false, start: addDaysIso(today, 5), end: addDaysIso(today, 8) }] }] });
    expect(section()!.textContent).toContain("Villa Fern: two stays on the same nights");
    expect(section()!.querySelector('a[href="/admin/hotel?booking=b"]')?.textContent).toBe("Mina Sol");
    expect(section()!.querySelector(`a[href="${airbnb.link}"]`)?.textContent).toBe("Open on Airbnb");
    await press("Not a problem");
    expect(mocks.saved).toEqual([["bookings/calendar/siteStays:allowOverlap", { stayId: "stay-1", others: ["b x"] }]]);
  });

  it("says when a calendar suddenly lists nothing, and that the nights are still closed", async () => {
    const left = { ...airbnb, sourceId: "source-1", propertyId: "villa-1" };
    await show({ ...none, left: [{ ...left, keeps: "waits" }, { ...left, id: "stay-2", keeps: "waits" }] });
    expect(section()!.textContent).toContain("Villa Fern: Airbnb dropped these stays: ");
    expect(section()!.textContent).toContain("after about 6 hours");
    await press("Open the nights");
    expect(mocks.saved).toEqual([["bookings/calendar/siteStays:openStays", { stayIds: ["stay-1", "stay-2"], onlyLeft: true }]]);
    await show({ ...none, left: [{ ...left, keeps: "all" }] });
    expect(section()!.textContent).toContain("stay closed until you open them");
    expect(section()!.textContent).not.toContain("by themselves");
  });

  it("asks whether a guest is there once only tonight is still closed", async () => {
    await show({ ...none, left: [{ ...airbnb, sourceId: "source-1", propertyId: "villa-1", keeps: "tonight" }] });
    expect(section()!.textContent).toContain("Only tonight is still closed");
    await press("Guest is there");
    expect(mocks.saved).toEqual([["bookings/calendar/siteStays:guestStays", { stayId: "stay-1", reason: "Airbnb guest" }]]);
  });

  it("opens Calendar links at the villa it names, and shows no button to someone who may not use it", async () => {
    const desk = { ...staffAccessFor("cashier", undefined), ownList: true as const, customerPermissions: ["note" as const], companyScope: true };
    const access = { ...desk, capabilities: { ...desk.capabilities, bookings: true, operations: true } };
    await show({
      ...none, news: [{ ...airbnb, what: "new" }], left: [{ ...airbnb, id: "stay-2", sourceId: "source-1", propertyId: "villa-1", keeps: "waits" }],
      silent: [{ id: "source-2", site: "agoda", propertyId: "villa-2", villa: "Villa Moss", since: null }]
    }, access);
    expect(section()!.querySelector('a[href="/admin/hotel?panel=ota-calendars&villa=villa-2"]')?.textContent).toBe("Fix the link");
    expect(section()!.querySelectorAll("button")).toHaveLength(0);
  });

  it("tells of new and moved bookings three at a time, each done by one tap", async () => {
    const news = [1, 2, 3, 4].map((n) => ({ ...airbnb, id: `stay-${n}`, what: n === 1 ? "moved" : "new", ...(n === 1 ? { was: { start: addDaysIso(today, 1), end: addDaysIso(today, 4) } } : {}) }));
    await show({ ...none, news });
    expect(section()!.querySelectorAll("li")).toHaveLength(3);
    expect(section()!.textContent).toContain("moved to");
    await press("Done");
    expect(mocks.saved).toEqual([["bookings/calendar/siteStays:seen", { stayIds: ["stay-1"] }]]);
    await press("Show 1 more");
    expect(section()!.querySelectorAll("li")).toHaveLength(4);
    await press("Done with all");
    expect(mocks.saved[1]).toEqual(["bookings/calendar/siteStays:seen", { stayIds: ["stay-1", "stay-2", "stay-3", "stay-4"] }]);
  });
});
