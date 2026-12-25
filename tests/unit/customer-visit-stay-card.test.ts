// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import StayCard from "@/components/admin/customer-visit/stay/StayCard";

const stay = vi.hoisted(() => ({ car: { visit: "a_ride", what: "Airport Transfer", start: 0, withName: null, status: "booked", own: false } }));
vi.mock("convex/react", () => ({
  useQuery: () => ({ bookingId: "b", place: "Villa", checkIn: "2026-12-23", checkOut: "2026-12-26", nights: 3, guests: 2, status: "booked", canEdit: false, preferences: null, ...stay }),
}));
vi.mock("@/platform/link", () => ({ default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as string) }));

it.each([
  [false, "/admin/customers/visit/a_ride"],
  [true, "/admin/customers/guest?visit=a_ride"],
])("opens the ride on its own address unless it is this customer's (own: %s)", async (own, href) => {
  stay.car.own = own;
  const host = document.createElement("div");
  const root = createRoot(host);
  const props = { visit: { key: "b_x_2026-12-23", bookingId: "b" }, customerId: "guest", permissions: [] };
  await act(async () => root.render(createElement(StayCard, props as never)));
  expect([...host.querySelectorAll("a")].find((link) => link.textContent === "Open the ride")?.getAttribute("href")).toBe(href);
  await act(async () => root.unmount());
});
