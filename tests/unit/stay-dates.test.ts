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

import { VillaCard } from "@/components/home/VillaCard";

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
  createElement(IntlProvider, intl, createElement(VillaCard, { property: villa, booked })),
));
const rate = () => host.querySelector('[data-testid="villa-card-rate"]')!.textContent;
const bookLink = () => [...host.querySelectorAll("a")].find((link) => link.getAttribute("href")?.includes("/booking"))!.getAttribute("href");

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
  it("shows the total for those nights and takes them to the booking page", async () => {
    await card();
    expect(rate()).toContain("฿9,000");
    expect(rate()).toContain("/night");
    expect(bookLink()).toBe("/booking?unit=sky-house");

    await act(async () => saveStayDates({ checkIn: from, checkOut: to }));
    expect(rate()).toContain("฿18,000");
    expect(rate()).toContain("2-night total");
    expect(bookLink()).toBe(`/booking?unit=sky-house&checkin=${from}&checkout=${to}`);
    // No photo: the placeholder, not a stock picture.
    expect(host.querySelector("img")).toBeNull();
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
  });
});
