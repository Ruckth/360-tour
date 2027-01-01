// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getHighestAllowedStepIndex, initialGuestCounts } from "@/lib/booking/booking";
import { getFunctionName, type FunctionReference } from "convex/server";
import { BookingFunnel } from "@/components/booking/BookingFunnel";
import { BOOKING_RULE_DEFAULTS } from "convex/shared/siteSettings";

const fixture = vi.hoisted(() => ({
  client: { query: vi.fn(), mutation: async () => null },
  guestProps: null as null | { adults: number; childCount: number },
  dateProps: null as null | { checkIn: string; checkOut: string; onChange: (range: { checkIn: string; checkOut: string }) => void },
  months: { blockedDates: [] as string[], pendingMonths: [], failedMonths: [], retry: () => {} },
}));
vi.mock("@/platform/navigation", () => ({ usePathname: () => "/booking", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ prefetch: () => {}, push: () => {}, replaceSearch: () => {} }), goBack: () => {} }));
vi.mock("use-intl", () => ({ useLocale: () => "en", useTranslations: () => Object.assign((key: string) => key, { rich: (key: string) => key }) }));
vi.mock("@/components/booking/BookingDatePicker", () => ({
  BookingRangePicker: (props: typeof fixture.dateProps) => {
    fixture.dateProps = props;
    return null;
  },
}));
vi.mock('convex/react', () => ({
  useConvex: () => fixture.client,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: false }),
  useMutation: () => async () => null,
  // The remember-me switch stays unanswered here.
  useQueries: () => ({}),
  useQuery: (ref: FunctionReference<"query">) => getFunctionName(ref) === "pos/guestAccount:profile" ? undefined : getFunctionName(ref) === "bookings/bookings:getBookingTerms"
    ? { version: "test-version", cancellationPolicy: "Free cancellation." }
    : [{ _id: 'p1', slug: 'garden-suite', name: 'Garden suite', tagline: '', description: '', pricePerNight: 500000, maxGuests: 8, bedrooms: 1, bathrooms: 1, area: 50, images: [], amenities: [], tourRoomIds: [], currency: 'THB', directDiscountPercent: 1500 }],
}));
vi.mock("@/lib/i18n/use-public-messages", async () => {
  const { getPublicMessages } = await import("@/lib/i18n/messages-loader");
  const messages = getPublicMessages("en");
  return { usePublicMessages: () => messages };
});
vi.mock("@/lib/booking/use-blocked-dates", () => ({ useVillaBlockedMonths: () => fixture.months, useStayBlockedDates: () => ({}) }));
vi.mock("@/components/booking/VillaSelector", () => ({ VillaSelector: () => null }));
vi.mock("@/components/booking/BookingPriceSummary", () => ({ BookingPriceSummary: () => null, PriceLines: () => null }));
vi.mock("@/components/booking/BookingPanels", () => ({
  DateStatus: () => null,
  GuestDetailsPanel: () => null,
  ReviewPanel: () => null,
  GuestCountsPanel: (props: { adults: number; childCount: number }) => {
    fixture.guestProps = props;
    return null;
  },
}));

describe("initialGuestCounts", () => {
  it.each([
    [{ guests: "4", adults: "", children: "" }, { adults: 4, children: 0 }],
    [{ guests: "4", adults: "", children: "1" }, { adults: 3, children: 1 }],
    [{ guests: "4", adults: "  ", children: " " }, { adults: 4, children: 0 }],
    [{ guests: " 4 ", adults: "abc", children: "" }, { adults: 4, children: 0 }],
    [{ guests: "4", adults: "2", children: "1" }, { adults: 2, children: 1 }],
    [{ guests: "", adults: "3", children: "" }, { adults: 3, children: 0 }],
    [{ guests: "4", adults: "0", children: "" }, { adults: 1, children: 0 }],
    [{ guests: "2", adults: "", children: "5" }, { adults: 1, children: 5 }],
    // No party in the link: two adults, within what the villa sleeps.
    [{ guests: "", adults: "", children: "" }, { adults: 2, children: 0 }],
    [{ guests: "x", adults: "", children: "-2" }, { adults: 2, children: 0 }],
    [{ guests: "", adults: "", children: "", maxGuests: 1 }, { adults: 1, children: 0 }],
    [{ guests: "", adults: "", children: "1", maxGuests: 2 }, { adults: 1, children: 1 }],
    [{ guests: "", adults: "", children: "", maxGuests: 8 }, { adults: 2, children: 0 }],
    [{ guests: "3.7", adults: "", children: "1.9" }, { adults: 2, children: 1 }],
  ])("%o starts with %o", (params, expected) => {
    expect(initialGuestCounts(params)).toEqual(expected);
  });
});

describe("booking progression", () => {
  // Party size is chosen with the dates, so an invalid party keeps the guest on the first step.
  it.each([
    [{ selectValid: false, guestsValid: true }, 0],
    [{ selectValid: true, guestsValid: false }, 0],
    [{ selectValid: true, guestsValid: true }, 1],
  ])("allows the furthest step for %o", (validity, step) => {
    expect(getHighestAllowedStepIndex(validity)).toBe(step);
  });
});

describe("booking link party size", () => {
  let root: Root | undefined;
  beforeEach(() => {
    // Each test is a new tab.
    window.sessionStorage.clear();
    window.history.replaceState(null, "");
    fixture.client.query.mockReset().mockResolvedValue({ bookingRules: BOOKING_RULE_DEFAULTS });
    // Already March 1 at the resort, though still February 28 in UTC.
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2027-02-28T18:00:00Z"));
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    document.body.innerHTML = "";
    fixture.guestProps = null;
    fixture.dateProps = null;
    fixture.months.blockedDates = [];
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    { maxAdvanceDays: 30, expected: { checkIn: "", checkOut: "", maxCheckIn: "2027-03-31" } },
    { maxAdvanceDays: 500, expected: { checkIn: "2028-04-04", checkOut: "2028-04-06", maxCheckIn: "2028-07-13" } },
  ])("checks a booking link against the configured $maxAdvanceDays-day window before continuing", async ({ maxAdvanceDays, expected }) => {
    const profile = Promise.withResolvers<{ bookingRules: typeof BOOKING_RULE_DEFAULTS }>();
    fixture.client.query.mockReturnValue(profile.promise);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(createElement(BookingFunnel, { initialCheckIn: "2028-04-04", initialNights: "2" })));
    const next = () => [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "continue");
    expect(next()?.disabled ?? true).toBe(true);

    await act(async () => profile.resolve({ bookingRules: { ...BOOKING_RULE_DEFAULTS, maxAdvanceDays } }));
    expect(fixture.dateProps).toMatchObject(expected);
    expect(next()?.disabled).toBe(!expected.checkIn);
  });

  it.each([
    [{ initialCheckIn: "2027-03-10", initialCheckOut: "oops" }, { checkIn: "2027-03-10", checkOut: "" }],
    [{ initialCheckIn: "2027-02-30", initialCheckOut: "2027-03-11" }, { checkIn: "", checkOut: "" }],
    [{ initialCheckIn: "2027-02-28", initialCheckOut: "2027-03-11" }, { checkIn: "", checkOut: "" }],
    [{ initialCheckIn: "2027-03-10", initialNights: "1e100" }, { checkIn: "2027-03-10", checkOut: "" }],
    [{ initialCheckIn: "2027-03-10", initialNights: "366" }, { checkIn: "2027-03-10", checkOut: "" }],
    [{ initialCheckIn: "2027-03-10", initialNights: "365.5" }, { checkIn: "2027-03-10", checkOut: "" }],
    [{ initialCheckIn: "2027-03-10", initialCheckOut: "2028-03-10" }, { checkIn: "2027-03-10", checkOut: "" }],
    [{ initialCheckIn: "9999-12-01", initialCheckOut: "9999-12-02" }, { checkIn: "", checkOut: "" }],
  ])("lets the guest repair a booking link with %o", async (params, expected) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(createElement(BookingFunnel, params)));

    expect(fixture.dateProps).toMatchObject(expected);
    const next = [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "continue");
    expect(next?.disabled).toBe(true);

    await act(async () => fixture.dateProps!.onChange({ checkIn: "2027-03-10", checkOut: "2027-03-11" }));
    expect(next?.disabled).toBe(false);
  });

  it("keeps the arrival and asks for a new departure when a booking link is shorter than the resort minimum", async () => {
    fixture.client.query.mockResolvedValue({ bookingRules: { ...BOOKING_RULE_DEFAULTS, minNights: 3 } });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(createElement(BookingFunnel, { initialCheckIn: "2027-03-10", initialNights: "2" })));
    expect(fixture.dateProps).toMatchObject({ checkIn: "2027-03-10", checkOut: "", minNights: 3 });
    const next = [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "continue")!;
    expect(next.disabled).toBe(true);
    await act(async () => fixture.dateProps!.onChange({ checkIn: "2027-03-10", checkOut: "2027-03-13" }));
    expect(next.disabled).toBe(false);
  });

  it("allows a booking within default rules if the resort profile cannot be read", async () => {
    fixture.client.query.mockRejectedValue(new Error("Profile unavailable"));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(createElement(BookingFunnel, { initialCheckIn: "2027-03-10", initialNights: "1" })));
    expect(fixture.dateProps).toMatchObject({ checkIn: "2027-03-10", checkOut: "2027-03-11", maxCheckIn: "2028-02-29" });
    expect([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "continue")?.disabled).toBe(false);
  });

  it.each([{ initialCheckOut: "2028-03-09" }, { initialNights: "365" }])("prefills a 365-night stay with %o", async (params) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(createElement(BookingFunnel, { initialCheckIn: "2027-03-10", ...params })));
    expect(fixture.dateProps).toMatchObject({ checkIn: "2027-03-10", checkOut: "2028-03-09" });
  });

  it("focuses and scrolls to the active step only when it changes", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const button = (name: string) =>
      [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === name)!;
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const render = async () => act(async () => root!.render(createElement(BookingFunnel, {
      initialProperty: "garden-suite", initialCheckIn: "2027-03-10", initialCheckOut: "2027-03-11",
    })));

    await render();
    expect(document.activeElement).toBe(document.body);
    expect(scroll).not.toHaveBeenCalled();

    await act(async () => button("continue").click());
    expect(document.activeElement).toBe(button("detailsPay"));
    expect(scroll).toHaveBeenLastCalledWith({ block: "start", behavior: "instant" });

    await act(async () => button("back").click());
    expect(document.activeElement).toBe(button("villaDates"));
    await act(async () => button("detailsPay").click());
    expect(document.activeElement).toBe(button("detailsPay"));

    button("back").focus();
    scroll.mockClear();
    await render();
    expect(document.activeElement).toBe(button("back"));
    expect(scroll).not.toHaveBeenCalled();

    fixture.months.blockedDates = ["2027-03-10"];
    await render();
    expect(document.activeElement).toBe(button("villaDates"));
    expect(scroll).toHaveBeenCalledOnce();
  });

  it.each([
    [{ initialGuests: "4" }, { adults: 4, childCount: 0 }],
    [{ initialGuests: "4", initialChildren: "1" }, { adults: 3, childCount: 1 }],
    [{}, { adults: 2, childCount: 0 }],
  ])("shows %o beside the dates on the first step", async (params, expected) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    // The fixture's garden suite sleeps eight, so the requested party fits.
    await act(async () => root!.render(createElement(BookingFunnel, {
      ...params, initialProperty: "garden-suite", initialCheckIn: "2027-03-10", initialCheckOut: "2027-03-11",
    })));
    expect(fixture.guestProps).toMatchObject(expected);
    const next = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "continue");
    expect(next?.disabled).toBe(false);
  });
});
