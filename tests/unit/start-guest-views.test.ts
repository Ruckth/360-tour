// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ExperiencesView } from "@/components/experiences/ExperiencesView";
import { RouteMessages } from "@/components/global/RouteMessages";
import { SiteFooter } from "@/components/global/SiteFooter";
import { HomeView } from "@/components/home/HomeView";
import { TrustRow, type TrustRowMethod } from "@/components/pay/TrustRow";
import { GoogleReviewLink } from "@/components/social/GoogleReviewLink";
import { FindMyTrip } from "@/components/trip/FindMyTrip";
import { IntlProvider } from "use-intl";
import { ServicesView, type ServiceResults } from "@/components/services/ServicesView";
import {
  getPublicMessages,
  getRouteScopedMessages,
  getSharedGuestMessages,
} from "@/lib/i18n/server-content";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";
import type { PublicVilla } from "@/lib/villas";
import { addDaysIso } from "@/lib/booking/dates";
import { forgetLastStay, saveLastStay } from "@/lib/booking/last-stay";
import { resortTodayIso } from "convex/shared/time";

vi.mock("@/platform/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
    React.createElement("a", { href, ...rest }, children),
}));
vi.mock("@/platform/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => React.createElement("img", { src, alt }),
}));

vi.mock("@/components/booking/BookingDatePicker", () => ({ BookingRangePicker: () => null }));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("convex/react", () => ({ useQuery: () => undefined, useQueries: () => ({}), useMutation: () => vi.fn(), useConvex: () => ({}) }));

const th = getPublicMessages("th");
const thaiIntl = { locale: "th", messages: th, children: null };
const en = getPublicMessages("en");
const intl = (node: React.ReactElement, messages = en, locale = "en") =>
  renderToStaticMarkup(React.createElement(IntlProvider, { locale, messages, timeZone: "Asia/Bangkok" } as unknown as React.ComponentProps<typeof IntlProvider>, node));

describe("shared guest views", () => {
  it("renders localized experiences with locale-prefixed navigation and chat fallbacks (no mailto-only actions)", () => {
    const html = renderToStaticMarkup(React.createElement(ExperiencesView, { locale: "th", publicMessages: th }));
    expect(html).toContain(th.Experiences.title);
    expect(html).toContain('href="/th/booking"');
    expect(html).toContain('href="/th/services"');
    // G21: Concierge actions open localized chat directly, never the Home contact anchor or mailto-only links.
    expect(html).not.toContain("#contact");
    expect(html).not.toContain("mailto:");
    // Hero CTA + 4 desktop cards + bottom CTA all open localized chat when no live services are available.
    const chatLinks = [...html.matchAll(/<a[^>]*href="\/th\/chat"[^>]*>/g)];
    expect(chatLinks).toHaveLength(6);
    expect(html).toContain(th.ServiceCatalog.all);
    document.body.innerHTML = html;
    const triggers = [...document.querySelectorAll('button[aria-haspopup="dialog"]')];
    expect(triggers.map((trigger) => trigger.getAttribute("aria-label")))
      .toEqual(Object.values(th.Experiences.items).map((item) => item.title));
    for (const trigger of triggers) {
      expect(document.getElementById(trigger.getAttribute("aria-describedby")!)?.textContent)
        .toBe(th.Experiences.secondaryCta);
    }
  });

  it("renders live experience prices and falls back cleanly for unmapped or disabled services", () => {
    const html = renderToStaticMarkup(React.createElement(ExperiencesView, {
      locale: "th",
      publicMessages: th,
      services: {
        "private-chef-dinner": {
          slug: "private-chef-dinner", name: "Private Chef Dinner", description: "Dinner", category: "Dining",
          durationMin: 180, price: 850000, currency: "THB", options: [{ durationMin: 180, price: 850000 }],
        },
        "thai-massage": {
          slug: "thai-massage", name: "Traditional Thai Massage", description: "Massage", category: "Wellness",
          durationMin: 60, price: 240000, currency: "THB",
          options: [{ durationMin: 60, price: 240000 }, { durationMin: 90, price: 320000 }],
        },
        // Archived / missing airport-transfer falls back to Ask us with no price.
        "airport-transfer": null,
      },
    }));
    document.body.innerHTML = html;
    expect(document.querySelector('[data-testid="experience-badge-privateChef"]')?.textContent).toBe("฿8,500");
    expect(document.querySelector('[data-testid="experience-badge-wellness"]')?.textContent)
      .toBe(th.ServiceCatalog.fromPrice.replace("{price}", "฿2,400"));
    expect(document.querySelector('[data-testid="experience-badge-beachWater"]')).toBeNull();
    expect(document.querySelector('[data-testid="experience-badge-arrivalConcierge"]')).toBeNull();
    expect(document.querySelector('[data-testid="experience-action-wellness"]')?.getAttribute("href"))
      .toContain("/th/chat?service=thai-massage&duration=60");
    expect(document.querySelector('[data-testid="experience-action-beachWater"]')?.getAttribute("href"))
      .toBe("/th/chat");
    expect(document.querySelector('[data-testid="experience-action-arrivalConcierge"]')?.getAttribute("href"))
      .toBe("/th/chat");
  });

  it("renders the service catalog's unavailable, empty and paged states", () => {
    const render = (result: ServiceResults, query = {}) => renderToStaticMarkup(React.createElement(IntlProvider, thaiIntl, React.createElement(ServicesView, {
      locale: "th", t: th.ServiceCatalog, query, directory: { categories: [{ name: "Spa" }], nextCategory: null } as never, result,
    })));
    expect(render(null)).toContain(th.ServiceCatalog.unavailable);
    expect(render({ page: [], isDone: true, continueCursor: "" } as never)).toContain(th.ServiceCatalog.empty);

    const html = render({
      page: [{ slug: "thai-massage", name: "Thai massage", category: "Spa", description: "Ninety minutes", durationMin: 90, price: 150000, currency: "THB" }],
      isDone: false,
      continueCursor: "next-1",
    } as never, { category: "Spa", query: "massage", cursor: "c0" });
    expect(html).toContain("Thai massage");
    expect(html).toContain('href="/th/chat?service=thai-massage&amp;returnTo=');
    expect(html).toContain('href="/th/services?category=Spa&amp;q=massage&amp;cursor=next-1"');
    expect(html).toContain('href="/th/services?category=Spa&amp;q=massage"');
    expect(html).toContain('action="/th/services"');
    expect(html).toContain('aria-current="page"');
  });

  it("renders no staff-typed reviews, ratings or Reviews section on home (W9)", () => {
    const villa = {
      id: "pool-villa", slug: "pool-villa", name: "Pool Villa", tagline: "Tagline", description: "Description",
      pricePerNight: 1_200_000, currency: "THB", maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 180,
      images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 1500, rating: { average: 4.9, count: 12 },
    } as PublicVilla;
    const html = intl(React.createElement(HomeView, { locale: "en", messages: en, villas: [villa] }));
    expect(html).not.toContain('id="reviews"');
    // The retired review section and rating stat (their keys are gone from the message files).
    expect(html).not.toContain("What Our Guests Say");
    expect(html).not.toContain("Guest Rating");
    expect(Object.keys(en.Resort.highlights)).toEqual(["villaTypes", "directSavings"]);
    expect(html).not.toMatch(/>4\.9</);
    expect(html).not.toMatch(/Koh Tao/i);
  });

  it("offers a returning guest their villa and dates in the lowest price's place, and only while that villa is sold", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const villa = {
      id: "pool-villa", slug: "pool-villa", name: "Pool Villa", tagline: "Tagline", description: "Description",
      pricePerNight: 1_200_000, currency: "THB", maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 180,
      images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 1500,
    } as PublicVilla;
    const checkIn = addDaysIso(resortTodayIso(), 20), checkOut = addDaysIso(checkIn, 2);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const home = (villas: PublicVilla[]) => act(async () => root.render(React.createElement(IntlProvider, { locale: "en", messages: en, timeZone: "Asia/Bangkok" } as never,
      React.createElement(HomeView, { locale: "en", messages: en, villas }))));
    const pill = () => container.querySelector('[data-testid="hero-continue-stay"]');
    await home([villa]);
    expect(pill()).toBeNull();
    expect(container.querySelector('[data-testid="hero-from-price"]')).not.toBeNull();
    await act(async () => saveLastStay({ unit: "pool-villa", checkIn, checkOut }));
    expect(pill()?.textContent).toContain("Pool Villa");
    expect(pill()?.getAttribute("href")).toBe(`/booking?unit=pool-villa&checkin=${checkIn}&checkout=${checkOut}`);
    expect(container.querySelector('[data-testid="hero-from-price"]')).toBeNull();
    await home([{ ...villa, id: "other", slug: "other" }]);
    expect(pill()).toBeNull();
    await act(async () => { forgetLastStay(); root.unmount(); });
    container.remove();
    vi.unstubAllGlobals();
  });

  it("links to our own Google listing only, opening it in a new tab without sending our page", () => {
    expect(intl(React.createElement(GoogleReviewLink, { href: null }))).toBe("");
    const place = "ChIJN1t_tDeuEmsRUsoyG83frY4";
    for (const unsafe of [
      "http://maps.app.goo.gl/x", "https://evil.example/google.com", "javascript:alert(1)", "https://user:pw@g.page/r/x",
      "https://mail.google.com/", "https://g.page/r/CTEST/review",
      `https://www.google.com/maps/place/Auralis?q=place_id:${place}`, `https://maps.app.goo.gl/%43${place.slice(1)}`,
    ]) {
      expect(intl(React.createElement(GoogleReviewLink, { href: unsafe })), unsafe).toBe("");
    }
    expect(intl(React.createElement(GoogleReviewLink, { href: `https://g.page/r/CTEST/review?placeid=${place}`, kind: "write" }))).toBe("");
    const read = intl(React.createElement(GoogleReviewLink, { href: "https://maps.app.goo.gl/abc123" }), th, "th");
    expect(read).toContain('href="https://maps.app.goo.gl/abc123"');
    expect(read).toContain('rel="noopener noreferrer"');
    expect(read).toContain(th.GoogleReviews.read);
    expect(read).toContain(th.GoogleReviews.newTab);
    expect(intl(React.createElement(GoogleReviewLink, { href: "https://g.page/r/CTEST/review", kind: "write" }))).toContain(en.GoogleReviews.write);
  });

  it("TrustRow names only the ways to pay it is given, in a fixed order, and mentions card details only with card", () => {
    const row = (methods: TrustRowMethod[], messages = en, locale = "en") => {
      document.body.innerHTML = intl(React.createElement(TrustRow, { methods }), messages, locale);
      return document.body;
    };
    expect(row([]).innerHTML).toBe("");
    const transfer = row(["transfer"]);
    expect(transfer.textContent).toContain(en.PayTrust.secure);
    expect([...transfer.querySelectorAll("li")].map((li) => li.textContent)).toEqual([en.PayTrust.transfer]);
    expect(transfer.textContent).not.toContain(en.PayTrust.cardNote);
    const all = row(["card", "transfer", "promptpay", "card"], th, "th");
    expect(all.querySelector("ul")?.getAttribute("aria-label")).toBe(th.PayTrust.waysToPay);
    expect([...all.querySelectorAll("li")].map((li) => li.textContent)).toEqual([th.PayTrust.transfer, th.PayTrust.promptpay, th.PayTrust.card]);
    expect(all.textContent).toContain(th.PayTrust.cardNote);
  });

  it("renders SiteFooter from shared guest messages and merges route-scoped namespaces via RouteMessages", () => {
    const errors: unknown[] = [];
    const sharedTh = getSharedGuestMessages("th");
    const HomeConsumer = () => React.createElement(HomeView, { locale: "th", messages: usePublicMessages(), villas: [] });
    const html = renderToStaticMarkup(
      React.createElement(
        IntlProvider,
        {
          locale: "th",
          messages: sharedTh,
          timeZone: "Asia/Bangkok",
          onError: (err: unknown) => errors.push(err),
        } as unknown as React.ComponentProps<typeof IntlProvider>,
        React.createElement(
          React.Fragment,
          null,
          React.createElement(SiteFooter),
          React.createElement(
            RouteMessages,
            { messages: getRouteScopedMessages("th", "home") },
            React.createElement(HomeConsumer),
          ),
          React.createElement(
            RouteMessages,
            { messages: getRouteScopedMessages("th", "findTrip") },
            React.createElement(FindMyTrip),
          ),
        ),
      ),
    );
    expect(errors).toEqual([]);
    expect(html).toContain(th.Legal.privacy.title);
    expect(html).toContain(th.Legal.terms.title);
    expect(html).toContain(th.FindTrip.title);
  });
});
