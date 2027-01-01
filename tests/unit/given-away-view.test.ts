// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GivenAwayView, type Given } from "@/components/admin/marketing/dashboard/GivenAway";
import { GIVEN_AWAY } from "../browser/given-away-data";

vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));

let root: Root, host: HTMLElement;
beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; });
const show = (given: Given | null | undefined, stays: string[] = []) => act(() => root.render(createElement(GivenAwayView, { given, orderHref: (id) => `/admin/receipt/${id}`, onOpenStay: (id) => stays.push(id) })));
const bar = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('ul[aria-label="Given away"] > li > button')].find((button) => button.textContent?.startsWith(name))!;

it("draws one bar for each way, opens who and which bill, and adds nothing up", () => {
  const stays: string[] = [];
  show(GIVEN_AWAY, stays);
  expect([...host.querySelectorAll('ul[aria-label="Given away"] > li')].map((li) => li.textContent)).toEqual([
    "Coupons฿5,400", "Staff discounts฿3,125", "Custom prices at the till฿800", "Refunds฿12,070", "Goodwill1 session + ฿1,200",
  ]);
  act(() => bar("Refunds").click());
  const rows = () => [...host.querySelectorAll('ul[aria-label="Refunds"] li')].map((li) => li.textContent);
  expect(rows()).toEqual([expect.stringMatching(/^Order #130.*Mint฿10,000$/), expect.stringMatching(/^Stay SEA-204.*Owner฿2,070$/)]);
  expect(host.textContent).toContain("The newest 2 of 60.");
  expect(host.querySelector('a[href="/admin/receipt/o5"]')?.textContent).toBe("Order #130");
  act(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Stay SEA-204")!.click());
  expect(stays).toEqual(["b1"]);
  // One bar at a time.
  act(() => bar("Goodwill").click());
  expect(rows()).toEqual([]);
  expect(host.textContent).toContain("1 session");
});

it("tells villa prices apart, with the list price and what was agreed", () => {
  show(GIVEN_AWAY);
  expect(host.textContent).toContain("Villa prices agreed for 2 stays: ฿105,000, list price ฿124,000");
  expect(host.textContent).toContain("Not in the bars");
  // The total of the bars is nowhere: whether a villa price counts isn't decided.
  expect(host.textContent).not.toMatch(/total/i);
});

it("opens nothing for someone who isn't shown who", () => {
  const bare = (sum: { amount: number; count: number }) => ({ ...sum, rows: [] });
  show({ ...GIVEN_AWAY, coupons: bare(GIVEN_AWAY.coupons), discounts: bare(GIVEN_AWAY.discounts), customPrices: bare(GIVEN_AWAY.customPrices), refunds: bare(GIVEN_AWAY.refunds), goodwill: { ...bare(GIVEN_AWAY.goodwill), units: 1 }, villas: { ...GIVEN_AWAY.villas, rows: [] }, partial: true });
  expect(host.querySelectorAll("button")).toHaveLength(0);
  expect(host.textContent).toContain("these are at least the amounts");
  expect(host.querySelector("summary")!.textContent).toBe("Given away · at least staff discounts ฿3,125, custom prices ฿800, goodwill 1 session + ฿1,200");
});

it("is one closed line that says what staff gave, sessions as sessions, and one plain line when there is nothing", () => {
  const none = { amount: 0, count: 0, rows: [] }, villas = { list: 0, agreed: 0, count: 0, rows: [] };
  const nothing: Given = { coupons: none, discounts: none, customPrices: none, refunds: none, goodwill: { ...none, units: 0 }, villas, partial: false };
  show({ ...nothing, coupons: GIVEN_AWAY.coupons, goodwill: { ...none, count: 1, units: 5 } });
  expect(host.querySelector("details")!.open).toBe(false);
  expect(host.querySelector("summary")!.textContent).toBe("Given away · goodwill 5 sessions");
  expect(host.querySelector("h2")!.textContent).toBe("Given away");
  show(nothing);
  expect(host.textContent).toBe("Given away · nothing in these dates");
  expect(host.querySelector("details")).toBeNull();
  show(undefined);
  expect(host.textContent).toBe("Given away · loading…");
});
