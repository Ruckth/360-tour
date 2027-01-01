// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { BOOKING_TERMS_FINGERPRINT, BOOKING_TERMS_VERSION, textFingerprint } from "../../convex/bookings/private/bookingTerms";
import { DIRECT_LATE_CHECKOUT_LOCAL, FREE_ARRIVAL_PICKUP_MIN_NIGHTS } from "../../convex/shared/guestPolicy";
import { LegalPage } from "@/components/legal/LegalPage";
import type { GuestFacts } from "@/lib/booking/use-guest-facts";
import { IntlProvider } from "use-intl";
import { resort } from "@/lib/data/resort-config";
import en from "../../messages/en.json";

vi.mock("@/lib/booking/use-guest-facts", () => ({ useGuestFacts: (initial?: GuestFacts | null) => initial ?? undefined }));
vi.mock("@/platform/navigation", () => ({ usePathname: () => "/terms" }));
vi.mock("@/platform/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ children, href }: { children: ReactNode; href: string }) => createElement("a", { href }, children) };
});

type Messages = typeof en;
/** Every message the Terms page can show. The booking terms version pins all of it, in every locale. */
const termsCopy = (messages: Messages) => ({
  lastUpdated: messages.Legal.lastUpdated,
  contactTitle: messages.Legal.contactTitle,
  returnHome: messages.Legal.returnHome,
  legalTerms: messages.Legal.terms,
  policyTerms: messages.GuestPolicy.terms,
});

/** The code values the Terms page prints into that copy: the free pickup nights, the free late check-out time and the contact email. */
const termsCodeValues = { pickupNights: FREE_ARRIVAL_PICKUP_MIN_NIGHTS, lateCheckout: DIRECT_LATE_CHECKOUT_LOCAL, contactEmail: resort.contactEmail };

// A stored terms version must name one wording. Changing any of that copy in any locale, or a code value
// it prints, changes the fingerprint embedded in the version stored on the booking.
it("the guest terms copy matches its pinned booking terms version", () => {
  const dir = path.resolve(import.meta.dirname, "../../messages");
  const copy = Object.fromEntries(readdirSync(dir).filter((file) => file.endsWith(".json")).sort().map((file) => (
    [file, termsCopy(JSON.parse(readFileSync(path.join(dir, file), "utf8")) as Messages)]
  )));
  expect(textFingerprint(JSON.stringify({ code: termsCodeValues, copy }))).toBe(BOOKING_TERMS_FINGERPRINT);
});

// The version date names the wording guests agreed to, so it must be the Terms page's "Last updated" date.
it("the booking terms version is the Terms page's Last updated date", () => {
  const date = new Date(`${BOOKING_TERMS_VERSION}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  expect(en.Legal.lastUpdated).toBe(`Last updated ${date}`);
});

// Card can be off (Settings › Guest payments), and one version must stay one wording whatever that switch says.
it("the Terms page offers card in no language", () => {
  const card = /\bcards?\b|karte|tarjeta|\bcarte\b|\bcarta\b|карт|カード|카드|卡|บัตร|कार्ड/i;
  const dir = path.resolve(import.meta.dirname, "../../messages");
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".json"))) {
    expect(JSON.stringify(termsCopy(JSON.parse(readFileSync(path.join(dir, file), "utf8")) as Messages)), file).not.toMatch(card);
  }
});

// So the fingerprint can't miss new copy: with every pinned message masked, the Terms page shows no
// words in any state it can render. Masking drops placeholders, so interpolated values never show here:
// Settings facts (times, minutes, the cancellation text) are kept in the settings history, and the code
// values the page prints are pinned above.
it("the Terms page shows no copy outside the pinned messages", () => {
  const mask = (value: unknown): unknown => typeof value === "string" ? "§"
    : Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, mask(item)]));
  const masked = {
    ...en,
    Legal: { ...en.Legal, lastUpdated: "§", contactTitle: "§", returnHome: "§", terms: mask(en.Legal.terms) },
    GuestPolicy: { ...en.GuestPolicy, terms: mask(en.GuestPolicy.terms) },
  };
  const cancel = "Full refund up to 7 days before arrival.";
  const policy = { checkInLocal: "14:00", checkOutLocal: "11:00", cancellationText: cancel, newStayHoldMinutes: 30, policyRevision: 1 };
  const states: Array<GuestFacts | null> = [
    { policy, siteMode: "demo", allInRates: true },
    { policy: { ...policy, cancellationText: null, checkOutLocal: "14:00" }, siteMode: "live", allInRates: false },
    null,
  ];
  for (const facts of states) {
    const intl = { locale: "en", messages: masked, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
    const html = renderToString(createElement(IntlProvider, intl, createElement(LegalPage, { kind: "terms", initialFacts: facts })));
    expect(html).toContain("§");
    const shown = html.replace(/<[^>]*>/g, " ").replace(/&[#\w]+;/g, " ").replaceAll("§", " ").replace(cancel, " ");
    expect(shown, JSON.stringify(facts)).not.toMatch(/\p{L}/u);
  }
});
