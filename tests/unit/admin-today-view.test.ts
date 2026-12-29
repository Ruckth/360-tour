// @vitest-environment happy-dom
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { resortMidnight } from "convex/shared/time";
import { serverTodayIso } from "@/components/admin/admin-bookings-shared";
import { addDaysIso } from "@/lib/booking/dates";

const mocks = vi.hoisted(() => ({ calls: [] as [string, unknown][], search: "", queue: { waiting: 3, inProgress: 0 } as unknown, complete: true, failHotel: false, failSpa: false, spaAddOns: undefined as unknown, late: [] as object[], refunds: [] as object[], stillComing: vi.fn(async () => null) }));
const today = serverTodayIso();
const stay = (id: string, checkIn: string, checkOut: string, owed = 0) => ({ _id: id, guestName: id, checkIn, checkOut, status: "confirmed", villaDue: owed, spaDue: 0, currency: "THB" });
function readMock(name: string, args: unknown) {
  mocks.calls.push([name, args]);
  if (args === "skip") return undefined;
  if (name === "bookings/admin:listForAdmin") return mocks.failHotel ? new Error("Hotel unavailable") : { complete: mocks.complete, bookings: [stay("a", today, addDaysIso(today, 2)), stay("b", today, addDaysIso(today, 1), 500), { ...stay("c", addDaysIso(today, -2), today), stayStatus: "checked_in" }, ...mocks.late] };
  if (name === "services/admin:listSchedule") {
    const start = resortMidnight(today);
    return mocks.failSpa ? new Error("Spa unavailable") : { appointments: [{ _id: "spaA", start: start + 82_800_000, end: start + 86_400_000, guestName: "Spa guest", serviceNameSnapshot: "Massage", status: "booked", ...(mocks.spaAddOns ? { serviceDurationMin: 45, addOns: mocks.spaAddOns } : {}) }, { start: start + 7_200_000, status: "cancelled" }, { start: start - 3_600_000, status: "booked" }] };
  }
  if (name === "messaging/adminChat:queueCounts") return mocks.queue;
  if (name === "pos/customerFollowUps:chaseDueCount") return { count: 3, more: false };
  if (name === "pos/commands/returnItems:toPay") return { rows: mocks.refunds, more: false };
  if (name === "bookings/guestLinks:todayCustomerLinks") return (args as { bookingIds: string[] }).bookingIds.includes("a") ? [{ bookingId: "a", customerId: "cust_a", tier: "gold" }] : [];
  return undefined;
}
vi.mock("convex/react", () => ({
  useMutation: () => mocks.stillComing,
  useQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => readMock(getFunctionName(reference), args),
  useQueries: (requests: Record<string, { query: Parameters<typeof getFunctionName>[0]; args: unknown }>) => {
    // Convex's subscription hook refreshes synchronously when the request identity changes.
    const [previous, setPrevious] = useState(requests);
    if (requests !== previous) setPrevious(requests);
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
  mocks.refunds = [];
  mocks.stillComing.mockClear();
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

  it("links a cashier directly to Checkout with no queries for other desks", async () => {
    await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("cashier") }, createElement(AdminTodayView))));
    expect(host.querySelectorAll("a")).toHaveLength(1);
    expect(linkCount("/admin/checkout")).toBe("Open Checkout");
    expect(host.textContent).toContain("Use the navigation to open a workspace");
    // Refunds they still have to pay out are theirs too; nothing else is asked.
    expect(new Set(mocks.calls.map(([name]) => name))).toEqual(new Set(["pos/commands/returnItems:toPay"]));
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
    expect(mocks.calls.filter(([name]) => name === "bookings/guestLinks:todayCustomerLinks").at(-1)?.[1]).toEqual({ bookingIds: ["a", "b"] });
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
    expect(mocks.stillComing).toHaveBeenCalledWith({ bookingId: "d", expectedRevision: 4 });

    // Once the stay is over nobody can still be coming: only the no-show is left to say.
    mocks.late = [{ ...missed, checkIn: addDaysIso(today, -4), checkOut: addDaysIso(today, -2) }];
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(strip()));
    expect(tiles()[0]).toBe("Did not arrive1");
    expect([...host.querySelectorAll("#today-list button")].map((button) => button.textContent).filter((text) => /Still coming|Cancel as no-show/.test(text ?? ""))).toEqual(["Cancel as no-show"]);

    // Said to be coming today: they are expected with today's arrivals.
    mocks.late = [{ ...missed, stillComingOn: today }];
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
