// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { resort } from "@/lib/data/resort-config";
import { aiOverview } from "../../convex/settings/aiProviders";
import en from "../../messages/en.json";
import th from "../../messages/th.json";

vi.mock("@/platform/navigation", () => ({ usePathname: () => "/privacy" }));
// The live guest facts from Settings; until they load the page uses the facts its route loader read (initial).
type Facts = import("@/lib/booking/use-guest-facts").GuestFacts;
const live = vi.hoisted(() => ({ facts: undefined as undefined | Facts }));
vi.mock("@/lib/booking/use-guest-facts", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/booking/use-guest-facts")>(),
  useGuestFacts: (initial?: Facts | null) => live.facts ?? initial ?? undefined,
}));
// The live remember-me switch (Settings, publicSwitches): unanswered (false) unless a test turns it on.
const switches = vi.hoisted(() => ({ rememberMe: false, methods: [] as string[] }));
vi.mock("@/lib/booking/guest-switches", () => ({ useRememberMeOffered: () => switches.rememberMe, usePublicPaymentMethods: () => switches.methods }));
const policy = (fields: Partial<Facts["policy"]> = {}): Facts["policy"] => ({ checkInLocal: "14:00", checkOutLocal: "11:00", cancellationText: null, newStayHoldMinutes: 30, policyRevision: 1, ...fields });
const facts = (fields: Partial<Facts> = {}): Facts => ({ policy: policy(), siteMode: "demo", allInRates: false, ...fields });
vi.mock("@/platform/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ children, href, className }: { children: ReactNode; href: string; className?: string }) => createElement("a", { href, className }, children) };
});

type Capture = typeof import("@/lib/marketing/capture");
type Messages = typeof en;
let capture: Capture;
let root: Root | null = null;

// Product and service names stay in Latin script in every translation, as do "QR" and the contact address.
const NAMES = ["Stripe Checkout", "Stripe", "PostHog", "Convex", "Clerk", "Resend", "Anthropic", "OpenAI", "OpenRouter", "Sentry", "AI", "QR", resort.contactEmail];
const LOCALES = ["en", "th", "zh-CN", "ja", "ko", "fr", "de", "es", "ru", "it", "hi"] as const;
const NON_LATIN = ["th", "ja", "ko", "zh-CN", "ru", "hi"] as const;
const readMessages = (locale: string) => JSON.parse(readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8")) as Messages;
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === label) as HTMLButtonElement | undefined;
/** Latin words left on the page once the allowed names are taken out. */
const latinWords = () => NAMES.reduce((rest, name) => rest.split(name).join(" "), text()).match(/[A-Za-z]{2,}/g) ?? [];

async function render(locale: string, messages: Messages, node: ReactNode) {
  const intl = { locale, messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(IntlProvider, intl, node)));
}
async function legalPage(locale: string, messages: Messages, kind: "privacy" | "terms") {
  const { LegalPage } = await import("@/components/legal/LegalPage");
  await render(locale, messages, createElement(LegalPage, { kind }));
}
async function choice(locale: string, messages: Messages) {
  const { AnalyticsChoice } = await import("@/components/legal/AnalyticsChoice");
  await render(locale, messages, createElement(AnalyticsChoice));
}
function blockStorage() {
  const blocked = { get: () => { throw new DOMException("blocked", "SecurityError"); }, configurable: true };
  const saved = ["localStorage", "sessionStorage"].map((name) => [name, Object.getOwnPropertyDescriptor(window, name)] as const);
  Object.defineProperty(window, "localStorage", blocked);
  Object.defineProperty(window, "sessionStorage", blocked);
  onTestFinished(() => saved.forEach(([name, d]) => void (d ? Object.defineProperty(window, name, d) : Reflect.deleteProperty(window, name))));
}

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  window.sessionStorage.clear();
  capture = await import("@/lib/marketing/capture");
});

afterEach(async () => {
  live.facts = undefined;
  switches.rememberMe = false;
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("privacy page", () => {
  it("shows the English policy, with the 90-day retention next to the 30-day attribution", async () => {
    capture.setConsent("no");
    await legalPage("en", en, "privacy");
    expect(document.querySelector("h1")?.textContent).toBe("Privacy policy");
    expect([...document.querySelectorAll("h2")].map((h) => h.textContent)).toEqual([
      "Information we collect", "How we use it", "News and offers", "Visit measurement", "Who receives it", "Your choices", "Contact",
    ]);
    // Offers only with agreement, kept apart from booking messages; the booking-form opt-ins are described once offered.
    expect(text()).toContain("only to guests who agree to them");
    expect(text()).toContain("Messages about a booking or bill you already have, and one feedback email after a stay, are sent either way.");
    expect(text()).not.toContain("offers box");
    expect(text()).not.toContain("Remember me");
    // Only ways to stop offers that exist today: telling us, or the account's offers switch. No email unsubscribe link yet.
    expect(text()).toContain("You can stop offers at any time by telling us, or by turning them off under “Offers and news” in your resort account.");
    expect(text()).not.toMatch(/unsubscribe/i);
    const measurement = [...document.querySelectorAll("p")].find((p) => p.textContent?.includes("in the 30 days before it"));
    expect(measurement?.textContent).toContain("Raw visit records and link-open records are kept for 90 days and then deleted; daily totals without personal identifiers are kept.");
    expect(measurement?.textContent).toContain("Measurement stays off until you allow it.");
    expect(text()).toContain("Measurement is off in this browser.");
    const mail = document.querySelector('a[href^="mailto:"]');
    expect(mail?.getAttribute("href")).toBe(`mailto:${resort.contactEmail}`);
    expect(mail?.parentElement?.textContent).toBe(`Email ${resort.contactEmail} with privacy questions.`);
    expect(document.querySelector('a[href="/"]')?.textContent).toBe("Return home");
  });

  it("describes remembered details exactly while the booking form's switch offers them", async () => {
    live.facts = facts();
    capture.setConsent("no");
    await legalPage("en", en, "privacy");
    expect(document.getElementById("remembered")).toBeNull();
    await act(async () => root!.unmount());
    document.body.innerHTML = "";
    switches.rememberMe = true;
    await legalPage("en", en, "privacy");
    const remembered = document.getElementById("remembered")?.parentElement?.textContent ?? "";
    // The days come from REMEMBER_ME_DAYS, the same constant the browser store and the form's notice use.
    expect(remembered).toContain("If you tick “Remember me on this device” when booking, your name, email and phone are saved in this browser for 90 days");
    expect(remembered).toContain("Payment details and booking links are never saved.");
    expect(remembered).toContain("tap “Forget me” on the booking form");
    await act(async () => root!.unmount());
    document.body.innerHTML = "";
    await legalPage("th", th, "privacy");
    expect(text()).toContain(th.GuestPolicy.consent.rememberMe);
    expect(latinWords()).toEqual([]);
  });

  it("shows the Thai policy, retention sentence included, with no English left", async () => {
    capture.setConsent("no");
    await legalPage("th", th, "privacy");
    expect(document.querySelector("h1")?.textContent).toBe(th.Legal.privacy.title);
    expect(text()).toContain(th.Legal.lastUpdated);
    expect(text()).toContain(th.Legal.privacy.measurementConsent);
    expect(th.Legal.privacy.measurementConsent).toContain("90 วัน");
    expect(th.Legal.privacy.measurementConsent).toContain("30 วัน");
    expect(text()).toContain(th.Legal.choice.off);
    expect(button(th.Legal.choice.turnOn)).toBeDefined();
    const mail = document.querySelector('a[href^="mailto:"]');
    expect(mail?.textContent).toBe(resort.contactEmail);
    expect(document.querySelector('a[href="/th"]')?.textContent).toBe(th.Legal.returnHome);
    expect(latinWords()).toEqual([]);
  });

  it.each(NON_LATIN)("leaves no English on the %s privacy and terms pages", async (locale) => {
    capture.setConsent("yes");
    const messages = readMessages(locale);
    await legalPage(locale, messages, "privacy");
    expect(text()).toContain(messages.Legal.choice.on);
    expect(latinWords()).toEqual([]);
    await act(async () => root!.unmount());
    document.body.innerHTML = "";
    live.facts = facts();
    await legalPage(locale, messages, "terms");
    expect(latinWords()).toEqual([]);
  });
});

describe("who reads the chat", () => {
  it.each(LOCALES)("%s names every company an AI setting can send chat messages to", (locale) => {
    const { sharingBody } = readMessages(locale).Legal.privacy;
    const names = aiOverview().providers.map(({ name }) => name);
    expect(names).toHaveLength(3);
    for (const name of names) expect(sharingBody).toContain(name);
  });
});

describe("stopping offers", () => {
  it.each(LOCALES)("%s names the account's own offers section, the switch that exists today", (locale) => {
    const messages = readMessages(locale);
    expect(messages.GuestPolicy.privacy.offersBody).toContain(messages.Account.offersTitle);
  });
});

describe("terms page", () => {
  it("shows the English terms in live mode", async () => {
    live.facts = facts({ siteMode: "live" });
    await legalPage("en", en, "terms");
    expect(document.querySelector("h1")?.textContent).toBe("Terms of use and booking");
    expect([...document.querySelectorAll("h2")].map((h) => h.textContent)).toEqual([
      "Prices", "Quotes, holds and payment", "Arrival and departure", "Cancellation", "Changes", "Contact",
    ]);
    expect(text()).not.toContain("24 hours");
    expect(text()).not.toContain("VAT");
    expect(document.querySelector('a[href^="mailto:"]')?.parentElement?.textContent).toBe(`Email ${resort.contactEmail} with booking questions.`);
    // The measurement choice belongs to the privacy page only.
    expect(document.querySelector("button")).toBeNull();
  });

  it("says the terms are unavailable, with no policy or site status, when the facts can't be read", async () => {
    await legalPage("en", en, "terms");
    expect(document.querySelector('[data-testid="terms-unavailable"]')?.textContent).toBe(en.GuestPolicy.terms.unavailable);
    expect([...document.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Contact"]);
    expect([...document.querySelectorAll("nav a")].map((a) => a.textContent)).toEqual(["Contact"]);
    expect(text()).not.toMatch(/demonstration|hold the dates|VAT|late check-out/);
  });

  it("shows the live hold minutes, times and cancellation text, word for word", async () => {
    live.facts = facts({ policy: policy({ checkInLocal: "15:00", checkOutLocal: "10:30", cancellationText: "Full refund up to 7 days before arrival.", newStayHoldMinutes: 45, policyRevision: 3 }) });
    await legalPage("en", en, "terms");
    expect(text()).toContain("we hold the dates for 45 minutes while you pay");
    expect(text()).toContain("Check-in is from 15:00 and check-out is by 10:30");
    expect(text()).toContain("Direct bookings include late check-out until 14:00.");
    expect(document.querySelector('[data-testid="cancellation-text"]')?.textContent).toBe("Full refund up to 7 days before arrival.");
    expect(text()).toContain("still applies if the policy changes later");
  });

  it("keeps the demonstration notice in demo mode (the default) and drops it in live mode", async () => {
    live.facts = facts();
    await legalPage("en", en, "terms");
    expect(document.querySelector("h2")?.textContent).toBe("Current site status");
    expect(text()).toContain("demonstration resort");
    await act(async () => root!.unmount());
    document.body.innerHTML = "";
    live.facts = facts({ siteMode: "live" });
    await legalPage("en", en, "terms");
    expect(text()).not.toMatch(/demonstration|demo/i);
    expect(document.querySelector("h2")?.textContent).toBe("Prices");
  });

  it("claims all-in direct rates only once the owner confirms them, and never for other sites", async () => {
    live.facts = facts();
    await legalPage("en", en, "terms");
    expect(text()).not.toContain("include VAT");
    expect(text()).toContain("Prices from other booking sites are shown as they list them");
    await act(async () => root!.unmount());
    document.body.innerHTML = "";
    live.facts = facts({ allInRates: true });
    await legalPage("en", en, "terms");
    expect(text()).toContain("Our direct rates on this site include VAT and service charge.");
  });

  it.each(LOCALES)("speaks of card payment only while guests are offered card (%s)", async (locale) => {
    const messages = readMessages(locale);
    const { holdPay, holdEnds } = messages.GuestPolicy.terms;
    onTestFinished(() => { switches.methods = []; });
    live.facts = facts();
    switches.methods = ["transfer"];
    await legalPage(locale, messages, "terms");
    expect(text()).not.toContain(holdPay);
    expect(text()).toContain(holdEnds);
    await act(async () => root!.unmount());
    document.body.innerHTML = "";
    switches.methods = ["transfer", "card"];
    await legalPage(locale, messages, "terms");
    expect(text()).toContain(holdPay);
    expect(text()).toContain(holdEnds);
  });

  it("asks guests to request the terms when Settings has no cancellation text", async () => {
    live.facts = facts();
    await legalPage("en", en, "terms");
    expect(text()).toContain("Ask us for the cancellation terms before you pay.");
    expect(document.querySelector('[data-testid="cancellation-text"]')).toBeNull();
  });

  it("shows the Thai terms", async () => {
    live.facts = facts({ policy: policy({ cancellationText: "ยกเลิกฟรีก่อนเช็กอิน 48 ชั่วโมง" }) });
    await legalPage("th", th, "terms");
    expect(document.querySelector("h1")?.textContent).toBe(th.Legal.terms.title);
    expect(text()).toContain(th.GuestPolicy.terms.pricesBody);
    expect(text()).toContain("ยกเลิกฟรีก่อนเช็กอิน 48 ชั่วโมง");
    expect(document.querySelector('a[href^="mailto:"]')?.textContent).toBe(resort.contactEmail);
    expect(document.querySelector('a[href="/th"]')?.textContent).toBe(th.Legal.returnHome);
    expect(latinWords()).toEqual([]);
  });
});

describe("terms page server render", () => {
  async function serverHtml(initialFacts: Facts | null) {
    const { renderToString } = await import("react-dom/server");
    const { LegalPage } = await import("@/components/legal/LegalPage");
    const intl = { locale: "en", messages: en, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
    const page = () => createElement(IntlProvider, intl, createElement(LegalPage, { kind: "terms", initialFacts }));
    return { html: renderToString(page()), page };
  }

  it("puts the demo notice in the first HTML and hydrates it without a mismatch", async () => {
    const { html, page } = await serverHtml(facts());
    expect(html).toContain("Current site status");
    expect(html).toContain("demonstration resort");
    const { hydrateRoot } = await import("react-dom/client");
    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = html;
    const errors: unknown[] = [];
    await act(async () => { root = hydrateRoot(container, page(), { onRecoverableError: (error) => errors.push(error) }); });
    expect(errors).toEqual([]);
    expect(text()).toContain("demonstration resort");
  });

  it("leaves the demo notice out of live-mode HTML, and says unavailable when the server read failed", async () => {
    const liveHtml = (await serverHtml(facts({ siteMode: "live" }))).html;
    expect(liveHtml).not.toMatch(/demonstration|Current site status/);
    expect(liveHtml).toContain("Prices");
    const failed = (await serverHtml(null)).html;
    expect(failed).toContain('data-testid="terms-unavailable"');
    expect(failed).not.toMatch(/demonstration|hold the dates/);
  });

  it("reads the facts for the route from the public profile, and null when Convex can't be read", async () => {
    const profile = { guestPolicy: policy({ newStayHoldMinutes: 45 }), siteMode: "live" as const, allInRates: true };
    const read = vi.fn(async (operation: (client: { query: () => Promise<unknown> }) => Promise<unknown>) => operation({ query: async () => profile }));
    vi.doMock("@/lib/server/convex-read", () => ({ readConvex: read }));
    const { getGuestFacts } = await import("@/lib/server/guest-facts");
    expect(await getGuestFacts()).toEqual({ policy: profile.guestPolicy, siteMode: "live", allInRates: true });
    read.mockResolvedValueOnce(null);
    expect(await getGuestFacts()).toBeNull();
    vi.doUnmock("@/lib/server/convex-read");
  });
});

describe("measurement choice", () => {
  it("switches measurement on and off in Thai", async () => {
    capture.setConsent("no");
    await choice("th", th);
    expect(text()).toContain(th.Legal.choice.off);
    await act(async () => button(th.Legal.choice.turnOn)!.click());
    expect(window.localStorage.getItem(capture.CONSENT_KEY)).toBe("yes");
    expect(text()).toContain(th.Legal.choice.on);
    await act(async () => button(th.Legal.choice.turnOff)!.click());
    expect(window.localStorage.getItem(capture.CONSENT_KEY)).toBe("no");
    expect(text()).toContain(th.Legal.choice.off);
    expect(latinWords()).toEqual([]);
  });

  it("says in Thai that the choice holds for this page only when the browser won't save it", async () => {
    blockStorage();
    await choice("th", th);
    await act(async () => button(th.Legal.choice.turnOn)!.click());
    expect(text()).toContain(th.Legal.choice.pageOnlyOn);
    await act(async () => button(th.Legal.choice.turnOff)!.click());
    expect(text()).toContain(th.Legal.choice.pageOnlyOff);
    expect(latinWords()).toEqual([]);
  });

  it("keeps the English wording", async () => {
    blockStorage();
    await choice("en", en);
    expect(text()).toContain("Measurement is off in this browser.");
    await act(async () => button("Turn on measurement")!.click());
    expect(text()).toContain("Measurement is on for this page only: this browser isn’t letting the site save the choice, so other tabs and later visits won’t know it.");
    expect(button("Turn off measurement")).toBeDefined();
  });
});

describe("legal component source", () => {
  it.each(["LegalPage.tsx", "AnalyticsChoice.tsx"])("%s has no hard-coded English copy", (file) => {
    const source = readFileSync(join(process.cwd(), "src/components/legal", file), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    // JSX text between tags, and string literals with a space in them (sentences, not class names or keys).
    // JSX text holds no code punctuation; that rules out code that merely sits between `=>` and a tag.
    const jsxText = [...source.matchAll(/>([^<>{}]*[A-Za-z]{2,}[^<>{}]*)</g)].map((m) => m[1].trim()).filter((value) => value && !/[;=()]/.test(value));
    const sentences = [...source.matchAll(/(['"`])((?:(?!\1).)*)\1/g)]
      .map((m) => m[2])
      .filter((value) => /[A-Z][a-z]+ [a-z]+/.test(value));
    expect(jsxText).toEqual([]);
    expect(sentences).toEqual([]);
  });
});
