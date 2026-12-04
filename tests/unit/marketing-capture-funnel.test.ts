// @vitest-environment happy-dom
import { act, createElement, useEffect, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { BookingFunnel } from "@/components/booking/BookingFunnel";
import { bookingFunnelProps } from "@/lib/booking/page-params";
import { guestSearch } from "@/start-app/guest/guest-route";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { BOOKING_RULE_DEFAULTS } from "convex/shared/siteSettings";

// The booking funnel in live mode with its panels stubbed: what reaches CouponField and bookings.create.
const fixture = vi.hoisted(() => ({
  // Stable across renders, like the real hooks, so the funnel's effects don't loop.
  t: Object.assign((key: string) => key, { rich: (key: string) => key }),
  coupon: null as null | { code: string | null; source: string },
  phone: { country: "TH", text: "+66812345678" } as { country: string; text: string },
  review: null as null | { onChangeStay: () => void },
  editName: null as null | ((name: string) => void),
  resume: vi.fn<(args: unknown) => Promise<null | "closed" | { bookingId: string; accessToken: string; quotedTotal?: number }>>(),
  queryInventory: vi.fn(({ includeSlug }: { includeSlug?: string }) => {
    const villa = {
      _id: "p1", slug: "pool-villa", name: "Pool villa", tagline: "", description: "", pricePerNight: 500000, maxGuests: 4,
      bedrooms: 1, bathrooms: 1, area: 50, images: [], amenities: [], tourRoomIds: [], currency: "THB", directDiscountPercent: 1500,
    };
    return includeSlug === "villa-101" ? [villa, { ...villa, _id: "p101", slug: "villa-101", name: "Villa 101" }] : [villa];
  }),
  terms: { version: "2026-11-12.abc", cancellationPolicy: "Free cancellation up to 48 hours before check-in." },
  createBooking: null as unknown as Mock<(client: unknown, args: { marketing?: unknown }) => Promise<{ bookingId: string; accessToken: string }>>,
}));
vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ prefetch: () => {}, push: () => {} }) }));
vi.mock("@/platform/intl", () => ({ useLocale: () => "en", useTranslations: () => fixture.t }));
vi.mock("@/platform/dynamic", () => ({ default: () => () => null }));
vi.mock("@/platform/link", () => ({ default: "a" }));

vi.mock("@/lib/i18n/use-public-messages", async () => {
  const { getPublicMessages } = await import("@/lib/i18n/messages-loader");
  const messages = getPublicMessages("en");
  return { usePublicMessages: () => messages };
});
vi.mock("@/lib/booking/use-blocked-dates", () => {
  const months = { blockedDates: [], pendingMonths: [], failedMonths: [], retry: () => {} };
  const stay = {};
  return { useVillaBlockedMonths: () => months, useStayBlockedDates: () => stay };
});
vi.mock("convex/react", () => {
  const client = { query: async () => ({ bookingRules: BOOKING_RULE_DEFAULTS }), mutation: (ref: Parameters<typeof getFunctionName>[0], args: { marketing?: unknown }) => {
    if (getFunctionName(ref) === "bookings/bookings:resumeGuestBooking") return fixture.resume(args);
    return fixture.createBooking(ref, args);
  } };
  return { useConvex: () => client, useQuery: (ref: unknown, args: { includeSlug?: string }) =>
    getFunctionName(ref as never) === "bookings/bookings:getBookingTerms" ? fixture.terms : fixture.queryInventory(args) };
});
vi.mock("@/components/booking/useCouponPreview", () => {
  const state = { preview: { status: "idle" }, retry: () => {} };
  return { useCouponPreview: () => state };
});
vi.mock("@/components/booking/CouponField", () => ({
  CouponField: (props: { code: string | null; source: string }) => {
    fixture.coupon = props;
    return null;
  },
}));
vi.mock("@/components/booking/VillaSelector", () => ({
  VillaSelector: ({ properties, onSelect }: ComponentProps<typeof import("@/components/booking/VillaSelector").VillaSelector>) =>
    properties.map(property => createElement("button", { key: property.slug, onClick: () => onSelect(property) }, property.slug)),
}));
vi.mock("@/components/booking/BookingPriceSummary", () => ({ BookingPriceSummary: () => null, PriceLines: () => null }));
vi.mock("@/components/booking/BookingStepNav", () => ({ BookingStepNav: () => null }));
vi.mock("@/components/booking/BookingPanels", () => ({
  DateStatus: () => null,
  GuestCountsPanel: () => null,
  GuestDetailsPanel: (props: { onGuestNameChange: (v: string) => void; onGuestEmailChange: (v: string) => void; onGuestPhoneChange: (v: { country: string; text: string }) => void }) => {
    fixture.editName = props.onGuestNameChange;
    useEffect(() => {
      props.onGuestNameChange("Anna Lee");
      props.onGuestEmailChange("anna@example.com");
      props.onGuestPhoneChange(fixture.phone);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return null;
  },
  ReviewPanel: ({ coupon, ...props }: { coupon: unknown; onChangeStay: () => void }) => {
    fixture.review = props;
    return coupon;
  },
}));

let root: Root;
const button = (label: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === label) as HTMLButtonElement;

async function openBookingLink(initialProperty: string, coupon = "") {
  // The Start /booking route: validated search, then the shared funnel.
  const search = guestSearch({ unit: initialProperty, checkin: "2030-01-10", checkout: "2030-01-12", guests: "2", coupon });
  const booking = createElement(BookingFunnel, bookingFunnelProps(search));
  await act(async () => root.render(booking));
}

const agree = () => act(async () => document.querySelector<HTMLInputElement>("#booking-terms-agree")!.click());

async function book(initialCoupon = "", initialProperty = "pool-villa") {
  await openBookingLink(initialProperty, initialCoupon);
  await act(async () => button("continue").click());
  await agree();
  await act(async () => button("continueToPay").click());
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2030-01-01T05:00:00Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/booking");
  fixture.coupon = null;
  fixture.phone = { country: "TH", text: "+66812345678" };
  fixture.review = null;
  fixture.resume.mockReset().mockResolvedValue(null);
  fixture.queryInventory.mockClear();
  fixture.createBooking = vi.fn().mockResolvedValue({ bookingId: "b1", accessToken: "t" });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("booking funnel capture", () => {
  it("carries the coupon of the link this tab arrived through, as a link coupon, and sends the link", async () => {
    window.sessionStorage.setItem("marketing-arrival", JSON.stringify({ slug: "f1", coupon: "dcnt-f1-20" }));
    await book();
    expect(fixture.coupon).toMatchObject({ code: "DCNT-F1-20", source: "link" });
    expect(fixture.createBooking).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      propertySlug: "pool-villa", marketing: { slug: "f1" }, acceptedTerms: { version: "2026-11-12.abc", locale: "en" },
    }));
  });

  it("keeps the URL's coupon over the carried one", async () => {
    window.sessionStorage.setItem("marketing-arrival", JSON.stringify({ slug: "f1", coupon: "DCNT-F1-20" }));
    await book("DCNT-SPA-500");
    expect(fixture.coupon).toMatchObject({ code: "DCNT-SPA-500", source: "link" });
  });

  it("adds the visitor key after consent, and sends nothing without a link or consent", async () => {
    await book();
    expect(fixture.coupon).toMatchObject({ code: null });
    expect(fixture.createBooking.mock.calls[0][1].marketing).toBeUndefined();

    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    window.history.pushState(null, "", "/booking");
    window.localStorage.setItem("analytics-consent-v2", "yes");
    window.localStorage.setItem("marketing-visitor", JSON.stringify({ visitorKey: `mv_${"b".repeat(32)}`, sessionId: "s1", lastActiveAt: 1 }));
    await book();
    expect(fixture.createBooking.mock.calls[1][1].marketing).toEqual({ visitorKey: `mv_${"b".repeat(32)}` });
  });
});

describe("recovering a submitted booking without reloading", () => {
  it("shows the existing payment link immediately when the create response was lost", async () => {
    fixture.createBooking.mockRejectedValueOnce(new Error("Response lost"));
    fixture.resume.mockResolvedValue({ bookingId: "original", accessToken: "private" });
    await book();
    const retry = window.history.state.guestBookingRetry;
    expect(fixture.resume).toHaveBeenCalledWith({ credential: retry.credential });
    expect(document.querySelector("a[data-testid=booking-pay-link]")?.getAttribute("href"))
      .toBe(`/booking/pay?bookingId=original&token=private&quoted=${retry.quoted}`);
    expect(fixture.createBooking).toHaveBeenCalledTimes(1);
  });

  it("recovers the original quote after a disconnect, even when the guest has edited the form", async () => {
    fixture.createBooking.mockRejectedValueOnce(new Error("Response lost"));
    fixture.resume.mockRejectedValueOnce(new Error("Offline"));
    await book();
    expect(document.body.textContent).toContain("unableToVerify");
    const { credential } = window.history.state.guestBookingRetry;
    await act(async () => fixture.editName!("A different guest"));
    fixture.resume.mockResolvedValue({ bookingId: "original", accessToken: "private", quotedTotal: 720000 });
    await act(async () => button("continueToPay").click());
    expect(fixture.resume.mock.calls).toEqual([[{ credential }], [{ credential }]]);
    expect(fixture.createBooking).toHaveBeenCalledTimes(1);
    expect(document.querySelector("a[data-testid=booking-pay-link]")?.getAttribute("href"))
      .toBe("/booking/pay?bookingId=original&token=private&quoted=720000");
  });

  it("clears a closed hold and waits for a new, intentional submission", async () => {
    fixture.createBooking.mockRejectedValueOnce(new Error("Response lost"));
    fixture.resume.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce("closed");
    await book();
    const previous = window.history.state.guestBookingRetry.credential;
    await act(async () => button("checkAgain").click());
    expect(document.body.textContent).toContain("payClosed");
    expect(window.history.state.guestBookingRetry).toBeNull();
    expect(fixture.createBooking).toHaveBeenCalledTimes(1);
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking).toHaveBeenCalledTimes(2);
    expect(window.history.state.guestBookingRetry.credential).not.toBe(previous);
  });

  it("keeps the same credential when reconnection confirms the first request did not create a booking", async () => {
    fixture.createBooking.mockRejectedValueOnce(new Error("Offline"));
    fixture.resume.mockRejectedValueOnce(new Error("Offline"));
    await book();
    const { credential } = window.history.state.guestBookingRetry;
    await act(async () => fixture.editName!("New guest"));
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking.mock.calls[1][1]).toMatchObject({ guestName: "New guest", retryCredential: credential });
  });
});

describe("booking terms", () => {
  it("shows the cancellation policy and holds Pay until the guest agrees", async () => {
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    expect(document.querySelector('[data-testid="booking-terms"]')?.textContent).toContain(fixture.terms.cancellationPolicy);
    expect(button("continueToPay").disabled).toBe(true);
    await agree();
    expect(button("continueToPay").disabled).toBe(false);
    await agree();
    expect(button("continueToPay").disabled).toBe(true);
    expect(fixture.createBooking).not.toHaveBeenCalled();
  });

  it("a policy change refused by the server clears the agreement and asks again", async () => {
    fixture.createBooking = vi.fn().mockRejectedValue(new ConvexError({ code: "terms_changed", message: "changed" }));
    await book();
    expect(document.body.textContent).toContain("termsChanged");
    expect(document.querySelector<HTMLInputElement>("#booking-terms-agree")!.checked).toBe(false);
    expect(button("continueToPay").disabled).toBe(true);
  });
});

describe("direct villa booking links", () => {
  it("submits the linked villa outside the default picker", async () => {
    await book("", "villa-101");
    expect(fixture.queryInventory).toHaveBeenCalledWith({ includeSlug: "villa-101" });
    expect(fixture.createBooking).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ propertySlug: "villa-101" }));
  });

  it("keeps the guest details and selected villa when the initially linked villa is retired mid-booking", async () => {
    await openBookingLink("villa-101");
    await act(async () => button("pool-villa").click());
    await act(async () => button("continue").click());
    const remaining = fixture.queryInventory({});
    await fixture.queryInventory.withImplementation(() => remaining, async () => {
      await openBookingLink("villa-101");
      await agree();
      await act(async () => button("continueToPay").click());
    });
    expect(fixture.createBooking).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      propertySlug: "pool-villa", guestName: "Anna Lee", guestEmail: "anna@example.com",
    }));
  });

  it("G26/G27: submits the normalized E.164 phone, and Change stay keeps the guest details", async () => {
    fixture.phone = { country: "TH", text: "+39 06 1234 5678" };
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    await act(async () => fixture.review!.onChangeStay());
    expect(button("continueToPay")).toBeUndefined();
    // Back on the stay step, the typed details are intact and Pay is one Continue away.
    await act(async () => button("continue").click());
    await agree();
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking).toHaveBeenCalledTimes(1);
    expect(fixture.createBooking).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      propertySlug: "pool-villa", checkIn: "2030-01-10", checkOut: "2030-01-12", guestPhone: "+390612345678",
    }));
    expect(window.location.href).not.toMatch(/anna|390612345678/i);
  });

  it("G26: keeps an invalid phone out of the booking by holding Guest details", async () => {
    fixture.phone = { country: "TH", text: "12345" };
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    expect(button("continueToPay").disabled).toBe(true);
    expect(fixture.createBooking).not.toHaveBeenCalled();
  });

  it("keeps active inventory selectable for retired villa links", async () => {
    await openBookingLink("archived-villa");
    expect(fixture.queryInventory).toHaveBeenCalledWith({ includeSlug: "archived-villa" });
    expect(button("continue")).toBeDefined();
    expect(fixture.createBooking).not.toHaveBeenCalled();
  });
});
