// @vitest-environment happy-dom
import { act, createElement, useEffect, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { BookingFunnel } from "@/components/booking/BookingFunnel";
import { currentRetry } from "@/components/booking/booking-funnel-helpers";
import { bookingFunnelProps } from "@/lib/booking/page-params";
import { guestSearch } from "@/start-app/guest/guest-route";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { BOOKING_RULE_DEFAULTS } from "convex/shared/siteSettings";
import { GUEST_MEMORY_KEY, rememberGuest } from "@/lib/booking/guest-memory";

// The booking funnel in live mode with its panels stubbed: what reaches CouponField and bookings.create.
const fixture = vi.hoisted(() => ({
  // Stable across renders, like the real hooks, so the funnel's effects don't loop. Guest policy
  // sentences (the hold and times, the remember-me notice) show their values, so a test can read them.
  t: Object.assign((key: string, values?: Record<string, unknown>) => /^(terms|consent)\./.test(key) && values ? `${key}(${Object.values(values).join(",")})` : key, { rich: (key: string) => key }),
  // Settings' live answers: the remember-me switch (undefined = not answered yet, an Error = the read
  // failed; useQueries returns it rather than throwing) and the guest policy.
  switches: undefined as undefined | Error | { rememberGuestDetails: boolean },
  profile: undefined as undefined | { guestPolicy: { checkInLocal: string; checkOutLocal: string; cancellationText: string | null; newStayHoldMinutes: number; policyRevision: number } },
  // Whether the stubbed contact fields type Anna's details on mount, and the values they last showed.
  typeDetails: true,
  details: null as null | { name: string; email: string; phone: { country: string; text: string } },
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
  // A signed-in guest's own profile (null: signed in, not linked; undefined: nobody signed in).
  account: undefined as undefined | null | { name: string; email: string; phone: string | null },
  // History entries under this one, and the browser's Back.
  below: [] as unknown[],
  back: () => {},
  terms: { version: "2026-11-12.abc", cancellationPolicy: "Free cancellation up to 48 hours before check-in." },
  createBooking: null as unknown as Mock<(client: unknown, args: { marketing?: unknown }) => Promise<{ bookingId: string; accessToken: string }>>,
}));
vi.mock("@/platform/navigation", () => ({
  usePathname: () => "/booking", useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    prefetch: () => {}, push: () => {}, replaceSearch: () => {},
    pushStep: (state: object) => { fixture.below.push(window.history.state); window.history.pushState({ ...window.history.state, ...state }, ""); },
  }),
  goBack: () => fixture.back(),
}));
vi.mock("use-intl", () => ({ useLocale: () => "en", useTranslations: () => fixture.t }));
vi.mock("@/components/booking/BookingDatePicker", () => ({ BookingRangePicker: () => null }));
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
  const answer = (ref: unknown, args: { includeSlug?: string }) => {
    const name = getFunctionName(ref as never);
    if (name === "bookings/bookings:getBookingTerms") return fixture.terms;
    if (name === "settings/guestPayments:publicSwitches") return fixture.switches;
    if (name === "settings/settings:publicProfile") return fixture.profile;
    if (name === "pos/guestAccount:profile") return fixture.account;
    return fixture.queryInventory(args);
  };
  return {
    useConvex: () => client,
    useConvexAuth: () => ({ isLoading: false, isAuthenticated: fixture.account !== undefined }),
    useQuery: answer,
    useQueries: (requests: Record<string, { query: unknown; args: { includeSlug?: string } }>) =>
      Object.fromEntries(Object.entries(requests).map(([key, request]) => [key, answer(request.query, request.args)])),
  };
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
  GuestDetailsPanel: (props: {
    guestName: string; guestEmail: string; guestPhone: { country: string; text: string }; children?: ReactNode;
    onGuestNameChange: (v: string) => void; onGuestEmailChange: (v: string) => void; onGuestPhoneChange: (v: { country: string; text: string }) => void;
  }) => {
    fixture.editName = props.onGuestNameChange;
    fixture.details = { name: props.guestName, email: props.guestEmail, phone: props.guestPhone };
    useEffect(() => {
      if (!fixture.typeDetails) return;
      props.onGuestNameChange("Anna Lee");
      props.onGuestEmailChange("anna@example.com");
      props.onGuestPhoneChange(fixture.phone);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return props.children ?? null;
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

/** Pay can be pressed (it says what is missing), but it sends nothing. */
async function payHeld() {
  const sent = fixture.createBooking.mock.calls.length;
  await act(async () => button("continueToPay").click());
  expect(fixture.createBooking.mock.calls).toHaveLength(sent);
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
  fixture.switches = undefined;
  fixture.profile = undefined;
  fixture.typeDetails = true;
  fixture.details = null;
  fixture.account = undefined;
  fixture.below = [];
  // The browser's Back: the entry below is shown again, and popstate says so.
  fixture.back = () => {
    window.history.replaceState(fixture.below.pop() ?? null, "");
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  };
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
    await payHeld();
    await agree();
    expect(button("continueToPay").disabled).toBe(false);
    await agree();
    await payHeld();
    expect(fixture.createBooking).not.toHaveBeenCalled();
  });

  it("a policy change refused by the server clears the agreement and asks again", async () => {
    fixture.createBooking = vi.fn().mockRejectedValue(new ConvexError({ code: "terms_changed", message: "changed" }));
    await book();
    expect(document.body.textContent).toContain("termsChanged");
    expect(document.querySelector<HTMLInputElement>("#booking-terms-agree")!.checked).toBe(false);
    await payHeld();
  });
});

// B3: the terms version covers the cancellation text only; the policy revision also covers the hold and times.
describe("the reviewed policy revision", () => {
  const profileAt = (policyRevision: number, fields: Partial<NonNullable<typeof fixture.profile>["guestPolicy"]> = {}) => ({
    guestPolicy: { checkInLocal: "14:00", checkOutLocal: "11:00", cancellationText: fixture.terms.cancellationPolicy, newStayHoldMinutes: 30, policyRevision, ...fields },
  });
  const policyLines = () => document.querySelector('[data-testid="booking-terms-policy"]')?.textContent ?? null;

  it("sends the revision the guest agreed under, and none (as before) while Settings haven't answered", async () => {
    await book();
    expect(fixture.createBooking.mock.calls[0][1]).toMatchObject({ acceptedTerms: { version: "2026-11-12.abc", locale: "en" } });
    expect((fixture.createBooking.mock.calls[0][1] as { policyRevision?: number }).policyRevision).toBeUndefined();

    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    window.history.pushState(null, "", "/booking");
    fixture.profile = profileAt(4);
    await book();
    expect(fixture.createBooking.mock.calls[1][1]).toMatchObject({ policyRevision: 4 });
    // Nothing changed, so the form looks as before: no hold or times block.
    expect(policyLines()).toBeNull();
  });

  it("a hold or times change while the page is open clears the agreement and shows the new hold and times", async () => {
    fixture.profile = profileAt(4);
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    await agree();
    expect(button("continueToPay").disabled).toBe(false);
    fixture.profile = profileAt(5, { newStayHoldMinutes: 45, checkInLocal: "15:00", checkOutLocal: "10:00" });
    await openBookingLink("pool-villa");
    expect(document.querySelector<HTMLInputElement>("#booking-terms-agree")!.checked).toBe(false);
    await payHeld();
    expect(document.body.textContent).toContain("termsChanged");
    expect(policyLines()).toBe("terms.holdMinutes(45)terms.arrivalTimes(15:00,10:00)");
    await agree();
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking).toHaveBeenCalledTimes(1);
    expect(fixture.createBooking.mock.calls[0][1]).toMatchObject({ policyRevision: 5 });
  });

  it("a policy_changed refusal books nothing, clears the agreement and re-shows the hold and times before the guest can confirm", async () => {
    fixture.profile = profileAt(4, { newStayHoldMinutes: 45 });
    fixture.createBooking = vi.fn()
      .mockRejectedValueOnce(new ConvexError({ code: "policy_changed", message: "changed" }))
      .mockResolvedValue({ bookingId: "b1", accessToken: "t" });
    await book();
    expect(document.body.textContent).toContain("termsChanged");
    expect(document.querySelector<HTMLInputElement>("#booking-terms-agree")!.checked).toBe(false);
    await payHeld();
    expect(policyLines()).toBe("terms.holdMinutes(45)terms.arrivalTimes(14:00,11:00)");
    // A coded refusal writes nothing: the retry credential is dropped and no earlier booking is looked up.
    expect(window.history.state.guestBookingRetry).toBeNull();
    expect(fixture.resume).not.toHaveBeenCalled();
    await agree();
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking).toHaveBeenCalledTimes(2);
  });

  it("a terms_changed refusal also re-shows the hold and times once the live policy arrives", async () => {
    fixture.profile = profileAt(4);
    fixture.createBooking = vi.fn().mockRejectedValueOnce(new ConvexError({ code: "terms_changed", message: "changed" }));
    await book();
    expect(document.querySelector<HTMLInputElement>("#booking-terms-agree")!.checked).toBe(false);
    // One Settings save changed the text and the hold; the live answer lands after the refusal.
    fixture.profile = profileAt(5, { newStayHoldMinutes: 45 });
    await openBookingLink("pool-villa");
    expect(policyLines()).toBe("terms.holdMinutes(45)terms.arrivalTimes(14:00,11:00)");
    await payHeld();
  });
});

// M10: Settings' rememberGuestDetails switch is off in production; these tests answer it both ways.
describe("remember me on this device", () => {
  const mia = { name: "Mia Chen", email: "mia@example.com", phone: "+66812345678" };
  const tick = () => document.querySelector<HTMLInputElement>("#booking-remember-me");
  const remount = async () => {
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    window.history.pushState(null, "", "/booking");
  };

  it("shows no tick, never prefills and keeps the device as it was while the switch is unanswered or its read failed", async () => {
    rememberGuest(mia);
    const kept = window.localStorage.getItem(GUEST_MEMORY_KEY);
    fixture.typeDetails = false;
    for (const answer of [undefined, new Error("publicSwitches failed")]) {
      fixture.switches = answer;
      await openBookingLink("pool-villa");
      await act(async () => button("continue").click());
      expect(document.querySelector('[data-testid="booking-remember-me"]')).toBeNull();
      expect(tick()).toBeNull();
      expect(fixture.details).toMatchObject({ name: "", email: "", phone: { text: "" } });
      expect(window.localStorage.getItem(GUEST_MEMORY_KEY)).toBe(kept);
      await remount();
    }
    fixture.typeDetails = true;
    await book();
    expect(fixture.createBooking).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(GUEST_MEMORY_KEY)).toBe(kept);
  });

  it("a switch answered off clears details an earlier 'on' period left on this device, and shows nothing", async () => {
    rememberGuest(mia);
    fixture.typeDetails = false;
    fixture.switches = { rememberGuestDetails: false };
    await openBookingLink("pool-villa");
    expect(window.localStorage.getItem(GUEST_MEMORY_KEY)).toBeNull();
    await act(async () => button("continue").click());
    expect(tick()).toBeNull();
    expect(fixture.details).toMatchObject({ name: "", email: "", phone: { text: "" } });
    // A booking made with the switch off saves nothing.
    await remount();
    fixture.typeDetails = true;
    await book();
    expect(fixture.createBooking).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(GUEST_MEMORY_KEY)).toBeNull();
  });

  it("fills nothing once the guest has typed any contact field, so two people's details never mix", async () => {
    rememberGuest(mia);
    fixture.typeDetails = false;
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    await act(async () => fixture.editName!("Ann"));
    fixture.switches = { rememberGuestDetails: true };
    await openBookingLink("pool-villa");
    expect(fixture.details).toEqual({ name: "Ann", email: "", phone: { country: "TH", text: "" } });
    expect(tick()).not.toBeNull();
    expect(button("consent.forgetMe")).toBeUndefined();
  });

  it("when on, fills the empty contact fields from this device, unticked, and Forget me clears the device and the form", async () => {
    rememberGuest(mia);
    fixture.typeDetails = false;
    fixture.switches = { rememberGuestDetails: true };
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    expect(fixture.details).toEqual({ name: "Mia Chen", email: "mia@example.com", phone: { country: "TH", text: "+66 81 234 5678" } });
    expect(tick()!.checked).toBe(false);
    expect(document.querySelector('[data-testid="booking-remember-me"]')?.textContent).toContain("consent.rememberMeNotice(90)");
    await act(async () => button("consent.forgetMe").click());
    expect(window.localStorage.getItem(GUEST_MEMORY_KEY)).toBeNull();
    expect(fixture.details).toMatchObject({ name: "", email: "", phone: { text: "" } });
    expect(button("consent.forgetMe")).toBeUndefined();
    expect(tick()).not.toBeNull();
  });

  it("never overwrites what the guest typed, and saves only the name, email and phone when ticked and the booking is created", async () => {
    rememberGuest(mia);
    const kept = window.localStorage.getItem(GUEST_MEMORY_KEY);
    // The guest types before the switch answers; its late answer fills nothing over their details.
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    fixture.switches = { rememberGuestDetails: true };
    await openBookingLink("pool-villa");
    expect(fixture.details).toMatchObject({ name: "Anna Lee", email: "anna@example.com", phone: { text: "+66812345678" } });
    expect(tick()!.checked).toBe(false);
    expect(button("consent.forgetMe")).toBeUndefined();
    // Not ticked: the device keeps what it had.
    await agree();
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(GUEST_MEMORY_KEY)).toBe(kept);

    await remount();
    window.localStorage.clear();
    fixture.createBooking = vi.fn()
      .mockRejectedValueOnce(new ConvexError({ code: "terms_changed", message: "changed" }))
      .mockResolvedValue({ bookingId: "b2", accessToken: "t2" });
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    await act(async () => tick()!.click());
    await agree();
    await act(async () => button("continueToPay").click());
    // Ticked but refused: no booking, so still nothing.
    expect(window.localStorage.getItem(GUEST_MEMORY_KEY)).toBeNull();
    await agree();
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking).toHaveBeenCalledTimes(2);
    expect(fixture.createBooking.mock.calls[1][1]).toMatchObject({ guestName: "Anna Lee" });
    expect(JSON.parse(window.localStorage.getItem(GUEST_MEMORY_KEY)!)).toEqual({ name: "Anna Lee", email: "anna@example.com", phone: "+66812345678", savedAt: Date.now() });
  });
});

// 108: a refresh is a new page on the same history entry (`history.state` stays), in the same tab.
describe("a refresh and Back on the booking form", () => {
  const refresh = async (unit = "pool-villa") => {
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    fixture.typeDetails = false;
    await openBookingLink(unit);
  };
  const back = () => act(async () => fixture.back());
  const onDetails = () => button("continueToPay") !== undefined;

  it("keeps the step, the villa and the typed contact, and still asks for the terms again", async () => {
    await openBookingLink("villa-101");
    await act(async () => button("pool-villa").click());
    await act(async () => button("continue").click());
    await agree();
    await refresh("villa-101");
    expect(onDetails()).toBe(true);
    expect(fixture.details).toEqual({ name: "Anna Lee", email: "anna@example.com", phone: { country: "TH", text: "+66812345678" } });
    expect(document.querySelector<HTMLInputElement>("#booking-terms-agree")!.checked).toBe(false);
    await agree();
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking.mock.calls[0][1]).toMatchObject({ propertySlug: "pool-villa", guestName: "Anna Lee", checkIn: "2030-01-10", checkOut: "2030-01-12" });
    // Nothing the guest typed is in the address, and nothing but the stay and the three fields is kept.
    expect(window.location.href).not.toMatch(/anna|812345678/i);
  });

  it("Back goes from the details to the stay, once, and the page's own Back and Continue leave no steps behind", async () => {
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    expect(fixture.below).toHaveLength(1);
    await back();
    expect(onDetails()).toBe(false);
    await act(async () => button("continue").click());
    await act(async () => button("back").click());
    expect(onDetails()).toBe(false);
    expect(fixture.below).toHaveLength(0);
  });

  it("carries the booking being sent over Back, so an unclear answer is asked about and never booked twice", async () => {
    fixture.createBooking.mockRejectedValueOnce(new Error("Response lost"));
    fixture.resume.mockRejectedValueOnce(new Error("Offline"));
    await book();
    const { credential } = window.history.state.guestBookingRetry;
    await back();
    expect(window.history.state.guestBookingRetry).toMatchObject({ credential });
    await act(async () => button("continue").click());
    expect(window.history.state.guestBookingRetry).toMatchObject({ credential });
    fixture.resume.mockResolvedValue({ bookingId: "original", accessToken: "private", quotedTotal: 720000 });
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking).toHaveBeenCalledTimes(1);
    expect(document.querySelector("a[data-testid=booking-pay-link]")).not.toBeNull();
  });

  it("carries it over Back after a refresh too", async () => {
    fixture.createBooking.mockRejectedValueOnce(new Error("Response lost"));
    fixture.resume.mockRejectedValueOnce(new Error("Offline"));
    await book();
    const { credential } = window.history.state.guestBookingRetry;
    // A new page knows only what its history entry holds.
    const { state } = window.history;
    window.history.replaceState(null, "");
    currentRetry();
    window.history.replaceState(state, "");
    await refresh();
    expect(onDetails()).toBe(true);
    await back();
    expect(window.history.state.guestBookingRetry).toMatchObject({ credential });
  });

  it("a hold that was let go stays forgotten on the entry below too", async () => {
    fixture.createBooking.mockRejectedValueOnce(new Error("Response lost"));
    fixture.resume.mockRejectedValueOnce(new Error("Offline"));
    await book();
    await back();
    await act(async () => button("continue").click());
    fixture.resume.mockResolvedValueOnce("closed");
    await act(async () => button("continueToPay").click());
    await back();
    expect(window.history.state.guestBookingRetry ?? null).toBeNull();
  });

  it("clears what it kept once the booking is written", async () => {
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    expect(window.sessionStorage.getItem("booking-draft:v1")).toContain("Anna Lee");
    await agree();
    await act(async () => button("continueToPay").click());
    expect(window.sessionStorage.getItem("booking-draft:v1")).toBeNull();
  });

  it("a new visit from another link takes that link's stay and starts with an empty contact", async () => {
    await openBookingLink("villa-101");
    await act(async () => button("pool-villa").click());
    await act(async () => button("continue").click());
    window.history.pushState(null, "", "/booking");
    await refresh("villa-101");
    expect(onDetails()).toBe(false);
    await act(async () => button("continue").click());
    // On a shared browser this may be somebody else.
    expect(fixture.details).toMatchObject({ name: "", email: "", phone: { text: "" } });
    await act(async () => button("back").click());
    fixture.typeDetails = true;
    await act(async () => button("continue").click());
    await agree();
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking.mock.calls[0][1]).toMatchObject({ propertySlug: "villa-101" });
  });

  it("forgets it after two hours, and reads nothing that isn't its own", async () => {
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    const kept = window.sessionStorage.getItem("booking-draft:v1")!;
    vi.mocked(Date.now).mockReturnValue(Date.parse("2030-01-01T07:00:01Z"));
    await refresh();
    expect(fixture.details).toMatchObject({ name: "", email: "", phone: { text: "" } });
    expect(window.sessionStorage.getItem("booking-draft:v1")).toBeNull();
    window.sessionStorage.setItem("booking-draft:v1", kept.replace('"TH"', '"XX"').replace(/"savedAt":\d+/, `"savedAt":${Date.now()}`));
    await refresh();
    expect(fixture.details).toMatchObject({ name: "", phone: { country: "TH", text: "" } });
  });
});

describe("a signed-in guest's own details", () => {
  const nok = { name: "Nok Dee", email: "nok@example.com", phone: "+66812345678" };
  const open = async () => {
    fixture.typeDetails = false;
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
  };

  it("fill the three fields once, and stay editable", async () => {
    fixture.account = nok;
    await open();
    expect(fixture.details).toEqual({ name: "Nok Dee", email: "nok@example.com", phone: { country: "TH", text: "+66 81 234 5678" } });
    await act(async () => fixture.editName!(""));
    expect(fixture.details).toMatchObject({ name: "", email: "nok@example.com" });
  });

  it("never mix with what is typed, and an account without a profile fills nothing", async () => {
    fixture.account = null;
    await open();
    expect(fixture.details).toMatchObject({ name: "", email: "" });
    await act(async () => fixture.editName!("Ann"));
    fixture.account = nok;
    await openBookingLink("pool-villa");
    expect(fixture.details).toMatchObject({ name: "Ann", email: "" });
  });

  it("come before what this device remembers of somebody", async () => {
    rememberGuest({ name: "Mia Chen", email: "mia@example.com", phone: "+66899999999" });
    fixture.switches = { rememberGuestDetails: true };
    fixture.account = { ...nok, phone: null };
    await open();
    expect(fixture.details).toEqual({ name: "Nok Dee", email: "nok@example.com", phone: { country: "TH", text: "" } });
    expect(button("consent.forgetMe")).toBeUndefined();
  });
});

// 106: Pay is never grey without a word.
describe("Pay with something missing", () => {
  it("goes to the first missing thing and marks it, and books nothing", async () => {
    await openBookingLink("pool-villa");
    await act(async () => button("continue").click());
    const box = document.querySelector<HTMLInputElement>("#booking-terms-agree")!;
    expect(button("continueToPay").disabled).toBe(false);
    expect(box.getAttribute("aria-invalid")).toBe("false");
    await act(async () => button("continueToPay").click());
    expect(document.activeElement).toBe(box);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(box.getAttribute("aria-describedby")!)?.textContent).toBe("agreeFirst");
    expect(fixture.createBooking).not.toHaveBeenCalled();
    await agree();
    expect(box.getAttribute("aria-invalid")).toBe("false");
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking).toHaveBeenCalledTimes(1);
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
    await agree();
    await act(async () => button("continueToPay").click());
    expect(fixture.createBooking).not.toHaveBeenCalled();
  });

  it("keeps active inventory selectable for retired villa links", async () => {
    await openBookingLink("archived-villa");
    expect(fixture.queryInventory).toHaveBeenCalledWith({ includeSlug: "archived-villa" });
    expect(button("continue")).toBeDefined();
    expect(fixture.createBooking).not.toHaveBeenCalled();
  });
});
