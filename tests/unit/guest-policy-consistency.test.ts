// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Doc } from "convex/_generated/dataModel";
import { buildPrompt } from "convex/concierge/prompt";
import { BOOKING_OFFERS_CONSENT_V1, CONSENT_LOCALES, CONSENT_WORDINGS } from "convex/shared/customerConsent";
import {
  directLateCheckout, FREE_ARRIVAL_PICKUP_MIN_NIGHTS, guestPolicyFrom, maxDirectDiscount, policyChanged, policySnapshot, stayTerms,
} from "convex/shared/guestPolicy";
import { mergeSiteSettings, type EffectiveSettings } from "convex/shared/siteSettings";
import { IntlProvider } from "use-intl";
import { locales } from "@/i18n/routing";
import type { GuestFacts } from "@/lib/booking/use-guest-facts";
import { getLocalizedDirectBenefits } from "@/lib/i18n/direct-benefits";
import { getLocationBullets, withGuestPolicyFallback, type PublicMessages } from "@/lib/i18n/public-content";
import en from "../../messages/en.json";
import { SITE_DEFAULTS } from "convex/shared/siteSettings";

/**
 * W11 "one set of facts": the Terms, the AI concierge prompt and the chat booking summary state the
 * same hold and cancellation facts, all read from Settings through shared/guestPolicy; perks follow the
 * same rules everywhere; claims depend on the owner's switches; copy never goes blank; the frozen
 * consent wording keeps every language by version.
 */

const live = vi.hoisted(() => ({ facts: undefined as GuestFacts | undefined }));
// Which ways to pay are on (Settings, publicSwitches): none here.
vi.mock("@/lib/booking/guest-switches", () => ({ useRememberMeOffered: () => false, usePublicPaymentMethods: () => [] }));
vi.mock("@/lib/booking/use-guest-facts", () => ({ useGuestFacts: (initial?: GuestFacts | null) => live.facts ?? initial ?? undefined }));
vi.mock("@/platform/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ children, href }: { children: ReactNode; href: string }) => createElement("a", { href }, children) };
});
const client = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn(), action: vi.fn() }));
vi.mock("convex/react", async (importOriginal) => ({ ...await importOriginal<typeof import("convex/react")>(), useConvex: () => client, useQuery: () => false }));

const readMessages = (locale: string) => JSON.parse(readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8")) as PublicMessages;
const CANCEL = "Full refund up to 7 days before arrival. Later cancellations are charged the first night.";
/** Settings as staff saved them: 45-minute holds, a custom cancellation text, policy revision 4. */
function savedSettings(fields: Partial<EffectiveSettings> = {}): EffectiveSettings {
  const base = mergeSiteSettings(null);
  return { ...base, checkInTime: "15:00", checkOutTime: "10:30", cancellationPolicy: CANCEL, bookingRules: { ...base.bookingRules, unpaidHoldMinutes: 45 }, policyRevision: 4, ...fields };
}
const factsFrom = (settings: EffectiveSettings): GuestFacts => ({ policy: guestPolicyFrom(settings), siteMode: settings.siteMode, allInRates: settings.allInRates });
const session = { _id: "session", _creationTime: 0, channel: "web", visitorId: "guest", createdAt: 0 } as unknown as Doc<"conversations">;
const promptFor = (settings: EffectiveSettings) => String(buildPrompt({ userMessage: "Can I cancel?", locale: "en" }, session, [], settings, [], Date.UTC(2026, 11, 1))[0].content);

let root: Root | null = null;
async function render(node: ReactNode, locale = "en", messages: PublicMessages = en) {
  const intl = { locale, messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(IntlProvider, intl, node)));
  return document.body.textContent ?? "";
}
async function unmount() {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
}
async function terms(facts: GuestFacts | undefined, locale = "en", messages: PublicMessages = en) {
  live.facts = facts;
  const { LegalPage } = await import("@/components/legal/LegalPage");
  const text = await render(createElement(LegalPage, { kind: "terms" }), locale, messages);
  await unmount();
  return text;
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(async () => {
  await unmount();
  live.facts = undefined;
  vi.unstubAllGlobals();
});

describe("hold and cancellation facts", () => {
  it("are the same in the Terms, the concierge prompt and the chat booking summary", async () => {
    const settings = savedSettings();
    const policy = guestPolicyFrom(settings);
    expect(policy).toEqual({ checkInLocal: "15:00", checkOutLocal: "10:30", cancellationText: CANCEL, newStayHoldMinutes: 45, policyRevision: 4 });

    const text = await terms(factsFrom(settings));
    expect(text).toContain("we hold the dates for 45 minutes while you pay");
    expect(text).toContain(CANCEL);
    expect(text).toContain("Check-in is from 15:00 and check-out is by 10:30");
    expect(text).toContain(`Stays of ${FREE_ARRIVAL_PICKUP_MIN_NIGHTS} nights or more booked directly with us include a free airport pickup on arrival`);

    const prompt = promptFor(settings);
    expect(prompt).toContain(`- Cancellation policy for new bookings: ${CANCEL}`);
    expect(prompt).toContain("its cancellation terms are the cancellationTerms get_my_bookings returns");
    expect(prompt).toContain("holds the dates for 45 minutes");
    expect(prompt).toContain("Check-in from 15:00, check-out by 10:30");
    expect(prompt).toContain(`free airport pickup on arrival for direct stays of ${FREE_ARRIVAL_PICKUP_MIN_NIGHTS} nights or more`);

    // getConfirmProposal answers from the same policy (convex/bookingRules.test.ts covers the server side).
    client.query.mockResolvedValue({
      property: "Pool Villa", checkIn: "2026-12-10", checkOut: "2026-12-12", guests: 2, nights: 2, subtotal: 20000, discountAmount: 0, total: 20000, currency: "THB",
      cancellationPolicy: policy.cancellationText ?? "", termsVersion: "terms-v1", termsAlreadyAccepted: false, unpaidHoldMinutes: policy.newStayHoldMinutes, holdExpiresAt: null,
    });
    const { ProposalPayClient } = await import("@/components/booking/ProposalPayClient");
    const summary = await render(createElement(ProposalPayClient, { token: "signed-proposal" }));
    expect(summary).toContain(CANCEL);
    expect(summary).toContain("45 minutes after you confirm");
  });

  it("treat only a change a guest would read as a new policy", () => {
    const before = guestPolicyFrom(savedSettings());
    expect(policyChanged(before, guestPolicyFrom(savedSettings({ ai: { ...mergeSiteSettings(null).ai, tone: "playful" }, policyRevision: 9 })))).toBe(false);
    expect(policyChanged(before, guestPolicyFrom(savedSettings({ cancellationPolicy: "No refunds." })))).toBe(true);
    expect(policyChanged(before, guestPolicyFrom(savedSettings({ checkOutTime: "12:00" })))).toBe(true);
  });

  it("show a stay its saved terms, a blank saved text as none, and an old stay as unavailable", () => {
    const stay = { policySnapshot: policySnapshot(guestPolicyFrom(savedSettings()), 1) };
    expect(stayTerms(stay)).toEqual({ saved: true, cancellationText: CANCEL });
    // What the guest agreed to wins over the snapshot (one text either way for a web booking).
    expect(stayTerms({ ...stay, termsAcceptance: { cancellationPolicy: "Agreed text." } })).toEqual({ saved: true, cancellationText: "Agreed text." });
    // A ranged stay keeps its saved offer, the same text staff see (admin governingPolicy).
    expect(stayTerms({ ...stay, termsAcceptance: { cancellationPolicy: "Agreed text." }, rangeOffer: { cancellationPolicy: "Offer text." } })).toEqual({ saved: true, cancellationText: "Offer text." });
    expect(stayTerms({ policySnapshot: policySnapshot(guestPolicyFrom(savedSettings({ cancellationPolicy: " " })), 1) })).toMatchObject({ saved: true, cancellationText: null });
    expect(stayTerms({})).toEqual({ saved: false });
  });
});

describe("late check-out", () => {
  it("is offered only while normal check-out is before 14:00, the same in perks, Terms and the concierge", async () => {
    expect(directLateCheckout("13:59")).toBe("14:00");
    expect(directLateCheckout("14:00")).toBeNull();
    expect(directLateCheckout("15:30")).toBeNull();
    for (const [checkOut, offered] of [["13:59", true], ["14:00", false]] as const) {
      const settings = savedSettings({ checkOutTime: checkOut });
      const perks = getLocalizedDirectBenefits(en, { checkOutLocal: checkOut }).map((item) => item.benefit);
      expect(perks.includes("Late check-out until 14:00"), checkOut).toBe(offered);
      expect((await terms(factsFrom(settings))).includes("late check-out until 14:00"), checkOut).toBe(offered);
      expect(promptFor(settings).includes("free late check-out until 14:00"), checkOut).toBe(offered);
    }
  });
});

describe("all-in rates", () => {
  it("are claimed only after the owner confirms them, and only for our direct rates", async () => {
    const off = savedSettings();
    expect(getLocalizedDirectBenefits(en, { checkOutLocal: "11:00" }).map((item) => item.benefit).join("\n")).not.toContain("VAT");
    expect(await terms(factsFrom(off))).not.toContain("include VAT");
    expect(promptFor(off)).toContain("Do not say whether rates include VAT or service charge");
    expect(promptFor(off)).not.toContain("all-in");

    const on = savedSettings({ allInRates: true });
    expect(getLocalizedDirectBenefits(en, { checkOutLocal: "11:00", allInRates: true }).map((item) => item.benefit)).toContain("All-in direct rates, VAT and service charge included");
    expect(await terms(factsFrom(on))).toContain("Our direct rates on this site include VAT and service charge.");
    expect(promptFor(on)).toContain("Our direct rates are all-in: VAT and service charge are included");
    expect(promptFor(on)).toContain("Prices on other booking sites are their own");
  });
});

describe("site mode", () => {
  it("keeps the demo framing by default and uses production copy in live mode", () => {
    const demo = promptFor(savedSettings());
    expect(demo).toContain("demo/preview experience");
    expect(demo).toContain("Label these values as demo defaults");
    const live = promptFor(savedSettings({ siteMode: "live" }));
    expect(live).not.toMatch(/demo/i);
    expect(live).toContain("Do not claim that Auralis Cove Retreat is independently verified");
    expect(live).toContain("BUSINESS PROFILE (current resort policy)");
  });
});

describe("direct-booking claims", () => {
  it("never lists the example cancellation text from the code as a perk", () => {
    const perks = getLocalizedDirectBenefits(en, { checkOutLocal: "11:00", cancellationText: SITE_DEFAULTS.cancellationPolicy });
    expect(perks.map((item) => item.benefit)).not.toContain(SITE_DEFAULTS.cancellationPolicy);
  });

  it.each(locales)("%s: perks carry the pickup condition, and the cancellation rule is the Settings text", (locale) => {
    const messages = readMessages(locale);
    const perks = getLocalizedDirectBenefits(messages, { checkOutLocal: "11:00", allInRates: true, cancellationText: CANCEL }).map((item) => item.benefit);
    expect(perks).toHaveLength(6);
    for (const perk of perks) expect(perk.trim()).not.toBe("");
    expect(perks[0]).toContain(String(FREE_ARRIVAL_PICKUP_MIN_NIGHTS));
    expect(perks[2]).toContain("14:00");
    expect(perks.at(-1)).toBe(CANCEL);
    // Until the facts load: no late check-out, no all-in claim, no cancellation rule.
    expect(getLocalizedDirectBenefits(messages)).toHaveLength(3);
    // The location list says transfers are arranged, never that one is included.
    expect(getLocationBullets(messages).at(-1)).toBe(messages.GuestPolicy.transferBullet);
  });

  it("drops the retired free-for-everyone claims from what guests read", () => {
    const shown = [...getLocalizedDirectBenefits(en).map((item) => item.benefit), ...getLocationBullets(en)].join("\n");
    expect(shown).not.toMatch(/transfer included|Free cancellation \(48h\)|No service fees|^Free airport pickup$/im);
    expect(shown).toContain(`Free airport pickup on arrival for direct stays of ${FREE_ARRIVAL_PICKUP_MIN_NIGHTS}+ nights`);
  });

  it("says save up to the largest active discount off our standard rate, never against online agencies", async () => {
    expect(maxDirectDiscount([{ directDiscountPercent: 500 }, { directDiscountPercent: 1250 }, { directDiscountPercent: 0 }])).toBe(1250);
    const { DirectPitch } = await import("@/components/home/HomeView");
    const positive = await render(createElement(DirectPitch, { villas: [{ directDiscountPercent: 500 }, { directDiscountPercent: 1250 }] }));
    expect(positive).toContain("Book direct and save up to 12.5% off our standard rate.");
    await unmount();
    const zero = await render(createElement(DirectPitch, { villas: [{ directDiscountPercent: 0 }] }));
    expect(zero).toContain("Book direct and get help from our own team.");
    expect(zero).not.toMatch(/save|%/);
    await unmount();
    // A villa whose OTA rate is cheaper still only shows its saving off our own standard rate.
    const cheaperOta = await render(createElement(DirectPitch, { villas: [{ directDiscountPercent: 1000, otaRates: [{ platform: "agoda", nightlyRate: 1 }] } as never] }));
    expect(cheaperOta).toContain("save up to 10% off our standard rate");
    expect(cheaperOta).not.toMatch(/travel agenc|OTA|online/i);
    for (const locale of locales) expect(readMessages(locale).GuestPolicy.homePitch.save, locale).toContain("{percent}");
  });
});

describe("missing translations", () => {
  function broken() {
    const th = readMessages("th");
    const policy = th.GuestPolicy as unknown as Record<string, Record<string, string | undefined> | string | undefined>;
    delete (policy.terms as Record<string, string | undefined>).holdQuote;
    (policy.benefits as Record<string, string>).arrivalPickup = "  ";
    delete (policy.benefits as Record<string, string | undefined>).lateCheckout;
    delete policy.transferBullet;
    return th;
  }

  it("fall back to English per message, never blank or a raw key", async () => {
    const resolved = withGuestPolicyFallback(broken(), en);
    expect(resolved.GuestPolicy.terms.holdQuote).toBe(en.GuestPolicy.terms.holdQuote);
    expect(resolved.GuestPolicy.benefits.arrivalPickup).toBe(en.GuestPolicy.benefits.arrivalPickup);
    expect(resolved.GuestPolicy.transferBullet).toBe(en.GuestPolicy.transferBullet);
    // The locale's own strings stay.
    expect(resolved.GuestPolicy.terms.pricesTitle).toBe(readMessages("th").GuestPolicy.terms.pricesTitle);
    const text = await terms(factsFrom(savedSettings()), "th", resolved);
    expect(text).toContain(en.GuestPolicy.terms.holdQuote);
    expect(text).not.toContain("GuestPolicy.");
  });

  it("are safe in the perk and location helpers even unresolved", () => {
    const raw = broken();
    const perks = getLocalizedDirectBenefits(raw, { checkOutLocal: "11:00" }).map((item) => item.benefit);
    expect(perks[0]).toBe(`Free airport pickup on arrival for direct stays of ${FREE_ARRIVAL_PICKUP_MIN_NIGHTS}+ nights`);
    expect(perks).toContain("Late check-out until 14:00");
    expect(getLocationBullets(raw).at(-1)).toBe("Airport transfers arranged by our team");
  });
});

describe("frozen consent wording", () => {
  it("keeps the offers box text in every language under its version", () => {
    expect(Object.keys(BOOKING_OFFERS_CONSENT_V1.texts).sort()).toEqual([...CONSENT_LOCALES].sort());
    expect([...CONSENT_LOCALES].sort()).toEqual([...locales].sort());
    for (const text of Object.values(BOOKING_OFFERS_CONSENT_V1.texts)) expect(text.trim()).not.toBe("");
    expect(BOOKING_OFFERS_CONSENT_V1.channels).toEqual(["email"]);
    // Not recordable yet: no grant can cite it until an email-verified capture step ships (WIRE-1).
    expect(CONSENT_WORDINGS[BOOKING_OFFERS_CONSENT_V1.version]).toBeUndefined();
  });
});

describe("retired demo wording", () => {
  // WIRE-1 removed these keys from the message files; no screen may render them.
  const RETIRED = /\b(secureCheckout|demoReadyNotice|demoSeedNotice|demoUnavailableNotice|demoPaymentNote|confirmDemoPayment(Cta)?|demoPaymentCopy|demoInvoice(Notice)?|demoReceipt|demoConfirmation|paymentMethodDemo|paidNotice|DemoDisclaimer|readyCopy|freeAirportPickup|noServiceFees|freeCancellation)\b/;
  function sources(dir: string): string[] {
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(ts|tsx)$/.test(file))
      .map((file) => join(dir, file));
  }
  it("is referenced by no app source", () => {
    const offenders = sources(join(process.cwd(), "src")).filter((file) => RETIRED.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
  it("is gone from every message file, with the review and rating keys W9 retired", () => {
    const RETIRED_KEYS = [
      "Home.readyCopy", "Villa.secureCheckout", "DemoDisclaimer", "Pricing.benefits", "Resort.locationBullets.transfer",
      "Booking.demoReadyNotice", "Booking.demoSeedNotice", "Booking.demoUnavailableNotice", "Booking.demoPaymentNote",
      "Booking.confirmDemoPayment", "Booking.confirmDemoPaymentCta", "Booking.demoPaymentCopy",
      "BookingDocuments.demoInvoice", "BookingDocuments.demoInvoiceNotice", "BookingDocuments.demoReceipt",
      "BookingDocuments.demoConfirmation", "BookingDocuments.paymentMethodDemo", "BookingDocuments.paidNotice",
      "Nav.reviews", "Home.testimonials", "Home.reviewsTitle", "Home.reviewsIntro", "Villa.whatGuestsSay",
      "A11y.ratingOutOfFive", "Resort.highlights.guestRating", "Resort.highlights.reviews",
    ];
    for (const locale of locales) {
      const messages: unknown = JSON.parse(readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"));
      const present = RETIRED_KEYS.filter((path) =>
        path.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], messages) !== undefined);
      expect(present, locale).toEqual([]);
    }
  });
});
