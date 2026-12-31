// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { addDaysIso } from "@/lib/booking/dates";
import { readStayDates, saveStayDates, villaBookingPath } from "@/lib/booking/stay-dates";
import { resortTodayIso } from "convex/shared/time";
import type { PublicVilla } from "@/lib/villas";

vi.mock("@/platform/link", () => ({
  default: ({ href, children, ...props }: { href: string; children?: ReactNode; [key: string]: unknown }) =>
    createElement("a", { href, ...props }, children),
}));

import { HomeVillas } from "@/components/home/HomeVillas";

const villa: PublicVilla = {
  id: "sky-house", slug: "sky-house", name: "Sky House", tagline: "", description: "", pricePerNight: 1_000_000,
  currency: "THB", maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [],
  directDiscountPercent: 1000,
};
const from = addDaysIso(resortTodayIso(), 10);
const to = addDaysIso(from, 2);

const intl = { locale: "en", messages: en, timeZone: "Asia/Bangkok", children: null } satisfies import("react").ComponentProps<typeof IntlProvider>;

let root: Root;
let host: HTMLDivElement;
const card = (booked = false) => act(async () => root.render(
  createElement(IntlProvider, intl, createElement(HomeVillas, { villas: [villa], booked: () => booked })),
));
const rate = () => host.querySelector('[data-testid="villa-card-rate"]')!.textContent;
const villaLink = () => host.querySelector("h3 a")!.getAttribute("href");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  saveStayDates({ checkIn: "", checkOut: "" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("dates picked on the home page (309)", () => {
  it("shows the total for those nights; the villa page takes them on", async () => {
    await card();
    expect(rate()).toContain("฿9,000");
    expect(rate()).toContain("/night");
    expect(villaLink()).toBe("/rooms/sky-house");

    await act(async () => saveStayDates({ checkIn: from, checkOut: to }));
    expect(rate()).toContain("฿18,000");
    expect(rate()).toContain("2-night total");
    // And the villa page's Book takes them to the booking page.
    expect(villaBookingPath("sky-house", readStayDates())).toBe(`/booking?unit=sky-house&checkin=${from}&checkout=${to}`);
    // No photo: the calm card with the resort's mark, not a stock picture.
    expect([...host.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual([expect.stringContaining("favicon.svg")]);
  });

  it("says Booked instead of a price for a taken villa", async () => {
    saveStayDates({ checkIn: from, checkOut: to });
    await card(true);
    expect(rate()).toBe("Booked");
  });

  it("forgets dates that have passed and half-picked stays add nothing to a link", () => {
    saveStayDates({ checkIn: "2020-01-01", checkOut: "2020-01-03" });
    expect(readStayDates()).toEqual({ checkIn: "", checkOut: "" });
    saveStayDates({ checkIn: from, checkOut: "" });
    expect(villaBookingPath("a b", readStayDates())).toBe("/booking?unit=a+b");
    // Longer than any stay can be booked: the check-out is dropped here as it is in booking.
    const after = (nights: number) => new Date(Date.parse(`${from}T00:00:00Z`) + nights * 86_400_000).toISOString().slice(0, 10);
    saveStayDates({ checkIn: from, checkOut: after(400) });
    expect(readStayDates()).toEqual({ checkIn: from, checkOut: "" });
    saveStayDates({ checkIn: from, checkOut: after(365) });
    expect(readStayDates()).toEqual({ checkIn: from, checkOut: after(365) });
  });
});
