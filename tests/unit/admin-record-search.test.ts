// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

const mocks = vi.hoisted(() => ({ calls: [] as [string, unknown][], failStays: false, manyStays: false }));
vi.mock("convex/react", () => ({
  useQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(reference);
    mocks.calls.push([name, args]);
    if (args === "skip") return undefined;
    if (name === "bookings/admin:searchBookings" && mocks.failStays) throw new Error("Stay source failed");
    if (name === "bookings/admin:searchBookings" && mocks.manyStays) return { stays: Array.from({ length: 6 }, (_, i) => ({ _id: `stay${i}`, guestName: `Guest ${i}`, checkIn: "2026-12-01" })), more: false, older: false };
    if (name === "bookings/admin:searchBookings") return { stays: [{ _id: "k57booking0000000000000000000001", guestName: "Maya Chen", checkIn: "2026-12-01" }], more: false, older: false };
    if (name === "messaging/adminChat:listSessions") return { sessions: [{ _id: "k57chat000000000000000000000001", channel: "line", visitorName: "Maya" }], continueCursor: null };
    if (name === "services/admin:searchAppointments") return { results: [{ _id: "spa1", start: Date.parse("2026-12-01T18:15:00Z"), guestName: "Maya Chen" }] };
    if (name === "pos/customerSearch:customerSuggest") return { customers: (args as { query: string }).query === "maya c" ? [{ _id: "k57customer000000000000000000001", name: "Maya Chen", contact: { kind: "phone", last4: "4821" }, tier: "gold", why: "name" }] : [], tags: [], records: [] };
    return undefined;
  },
}));
vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));
import { AdminRecordSearch, AdminSearchShortcuts } from "@/components/admin/AdminRecordSearch";
import { matchingActions, readRecent, rememberRecord, searchActions } from "@/components/admin/search-shortcuts";
import { ADMIN_NAV } from "@/components/admin/admin-routes";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { PHUKET, staffAccessFor } from "./admin-shell-convex";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.calls = [];
  mocks.failStays = false;
  mocks.manyStays = false;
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
const render = async (query: string, role: "owner" | "manager" | "cashier" = "manager", branches?: typeof PHUKET[]) => {
  await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor(role, undefined, branches) }, createElement(AdminRecordSearch, { query, onOpen: () => {} }))));
};
const settle = () => act(async () => { vi.advanceTimersByTime(350); });

describe("admin Search record results (D03)", () => {
  it("groups permitted stays, chats and appointments, each opening its record in one activation", async () => {
    await render("maya");
    await settle();
    expect(host.querySelector('section[aria-label="Stays"] a')?.getAttribute("href")).toBe("/admin/hotel?booking=k57booking0000000000000000000001");
    expect(host.querySelector('section[aria-label="Chats"] a')?.getAttribute("href")).toBe("/admin/chats?session=k57chat000000000000000000000001");
    const appointment = host.querySelector('section[aria-label="Appointments"] a');
    expect(appointment?.getAttribute("href")).toBe("/admin/staff/calendar?date=2026-12-02&appointment=spa1");
    expect(appointment?.textContent).toContain("01:15");
    expect(mocks.calls).toContainEqual(["bookings/admin:searchBookings", { query: "maya" }]);
  });

  it("keeps authorized Spa results when Hotel and Chats access is removed", async () => {
    await render("maya");
    await settle();
    expect(host.querySelectorAll("a")).toHaveLength(3);
    await render("maya", "manager", [PHUKET]);
    expect(host.querySelectorAll("a")).toHaveLength(1);
    expect(host.querySelector('section[aria-label="Appointments"] a')).not.toBeNull();
    expect(mocks.calls.at(-1)).toEqual(["services/admin:searchAppointments", { query: "maya" }]);
  });

  it("recovers a rejected source without losing the current query or healthy results", async () => {
    mocks.failStays = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await render("maya");
      await settle();
      const chat = host.querySelector('section[aria-label="Chats"] a');
      const appointment = host.querySelector('section[aria-label="Appointments"] a');
      expect(chat).not.toBeNull();
      expect(appointment).not.toBeNull();
      const retry = host.querySelector<HTMLButtonElement>('section[aria-label="Stays"] button')!;
      expect(retry.textContent).toContain("Retry stays search");
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not search stays");
      mocks.failStays = false;
      await act(async () => retry.click());
      expect(host.querySelector('section[aria-label="Stays"] a')?.textContent).toContain("Maya Chen");
      expect(host.querySelector('section[aria-label="Chats"] a')).toBe(chat);
      expect(host.querySelector('section[aria-label="Appointments"] a')).toBe(appointment);
      expect(mocks.calls.at(-1)).toEqual(["bookings/admin:searchBookings", { query: "maya" }]);
    } finally {
      errors.mockRestore();
    }
  });

  it("never asks for records a cashier can't open", async () => {
    await render("maya", "cashier");
    await settle();
    expect(host.querySelector("a")).toBeNull();
    expect(mocks.calls).toHaveLength(0);
  });

  it("shows nothing for text that changed since the last lookup, or under two characters", async () => {
    await render("maya");
    await settle();
    await render("mayb");
    expect(host.querySelector("a")).toBeNull();
    await render("m");
    await settle();
    expect(host.querySelector("a")).toBeNull();
  });
});

const links = (label: string) => [...host.querySelectorAll(`section[aria-label="${label}"] a`)];
const shortcuts = async (email = "staff@example.com") => {
  await act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor("owner", email) }, createElement(AdminSearchShortcuts, { onOpen: () => {} }))));
};

describe("admin Search: customers, actions and recent records (A04: 21, 159)", () => {
  it("lists customers first, with the phone ending and tier", async () => {
    await render("maya c", "owner");
    await settle();
    expect(host.querySelector("section")?.getAttribute("aria-label")).toBe("Customers");
    expect(links("Customers")[0].getAttribute("href")).toBe("/admin/customers/k57customer000000000000000000001");
    expect(links("Customers")[0].textContent).toBe("Maya ChenPhone ending 4821 · Gold");
    expect(mocks.calls).toContainEqual(["pos/customerSearch:customerSuggest", expect.objectContaining({ query: "maya c" })]);
  });

  it("drops yesterday's names from the browser as soon as the list is read (review nit)", () => {
    rememberRecord("owner", "2026-12-29", { kind: "chat", href: "/admin/chats?session=1", label: "Maya" });
    expect(readRecent("owner", "2026-12-30")).toEqual([]);
    expect(JSON.stringify({ ...localStorage })).not.toContain("Maya");
  });

  it("says when more stays match than it lists (118)", async () => {
    await render("maya");
    await settle();
    expect(host.textContent).not.toContain("More stays match");
    mocks.manyStays = true;
    await render("mayb");
    await settle();
    expect(links("Stays")).toHaveLength(5);
    expect(host.querySelector('section[aria-label="Stays"] [role="status"]')?.textContent).toBe("More stays match. Type more to narrow them.");
  });

  it("offers the action the words ask for, and none for part of a guest's name", async () => {
    await render("new booking");
    await settle();
    expect(links("Actions").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["New booking", "/admin/hotel?new=1"]]);
    await render("receipt");
    await settle();
    expect(links("Actions").map((a) => a.getAttribute("href"))).toEqual(["/admin/checkout?find=receipt"]);
    await render("ma");
    await settle();
    expect(links("Actions")).toEqual([]);
  });

  it("offers only what this person's menu opens, and New customer only to someone who may add one", () => {
    const labels = (pages: string[], add: boolean) => searchActions(pages.map((href) => ({ href })), add).map((action) => action.label);
    expect(labels(ADMIN_NAV.map((item) => item.href), true)).toEqual(["New booking", "New appointment", "New customer", "Find receipt"]);
    expect(labels(["/admin/checkout", "/admin/customers"], false)).toEqual(["Find receipt"]);
    expect(matchingActions("new", searchActions(ADMIN_NAV, true))).toHaveLength(3);
  });

  it("keeps the last five records opened from search for this person, today only", async () => {
    vi.setSystemTime(new Date("2026-12-01T03:00:00Z"));
    await render("maya c", "owner");
    await settle();
    for (const label of ["Customers", "Stays", "Chats", "Appointments"]) await act(async () => (links(label)[0] as HTMLAnchorElement).click());
    await shortcuts();
    expect(links("Recent").map((a) => a.textContent)).toEqual(["Maya Chen", "Maya", "Maya Chen", "Maya Chen"]);
    expect(links("Recent")[0].getAttribute("href")).toContain("/admin/staff/calendar");
    expect(links("Actions")).toHaveLength(4);
    await shortcuts("other@example.com");
    expect(links("Recent")).toEqual([]);
    vi.setSystemTime(new Date("2026-12-02T03:00:00Z"));
    await act(async () => root.render(null));
    await shortcuts();
    expect(links("Recent")).toEqual([]);
  });
});
