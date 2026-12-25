// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import messages from "../../messages/en.json";
import type { CaptureResult } from "posthog-js";
import { gunzipSync } from "node:zlib";

/*
 * M1 with the real posthog-js (not a stand-in), offline: fetch, XMLHttpRequest and sendBeacon are
 * replaced so nothing leaves the test, and every request is checked to go only to the fake host.
 * Checks the SDK's own final state, not just which methods were called.
 */

const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("@/platform/navigation", () => ({ usePathname: () => nav.pathname }));
vi.mock("@/platform/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ children, href }: { children: ReactNode; href: string }) => createElement("a", { href }, children) };
});
vi.mock('convex/react', async (importOriginal) => ({ ...await importOriginal<typeof import('convex/react')>(), useConvex: () => null }));

const HOST = "https://ph.invalid";
const OPT_KEY = "__ph_opt_in_out_phc_test";
const intl = { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
const requests: string[] = [];
const beacon = vi.fn((...[url]: [url: string, body?: unknown]) => (requests.push(url), true));

/** What the SDK actually put on the wire through sendBeacon: each sent event, decompressed. */
async function beaconEvents(): Promise<{ event: string; properties: Record<string, unknown> }[]> {
  const batches = await Promise.all(beacon.mock.calls.map(async ([, body]) => {
    const bytes = body instanceof Blob ? Buffer.from(await body.arrayBuffer()) : Buffer.from(String(body));
    const text = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes).toString() : bytes.toString();
    const payload = JSON.parse(text) as { batch?: unknown[] } | unknown[];
    return (Array.isArray(payload) ? payload : payload.batch ?? [payload]) as { event: string; properties: Record<string, unknown> }[];
  }));
  return batches.flat();
}
let root: Root | null = null;

class OfflineXhr {
  readyState = 0;
  status = 200;
  responseText = "{}";
  onreadystatechange: (() => void) | null = null;
  open(_method: string, url: string) {
    requests.push(url);
  }
  setRequestHeader() {}
  send() {}
  abort() {}
  addEventListener() {}
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", HOST);
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    requests.push(String(url));
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  vi.stubGlobal("XMLHttpRequest", OfflineXhr);
  Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
  // A desktop browser: PostHog drops events from what it takes for bots, and happy-dom says it is automated.
  Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36", configurable: true });
  Object.defineProperty(navigator, "webdriver", { value: false, configurable: true });
  requests.length = 0;
  beacon.mockClear();
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.cookie.split(";").forEach((cookie) => (document.cookie = `${cookie.split("=")[0].trim()}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`));
  window.history.replaceState(null, "", "/");
  nav.pathname = "/";
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  // Every request went to the fake host: no live analytics.
  expect(requests.filter((url) => !url.startsWith(HOST))).toEqual([]);
});

const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); });

/** The page's modules and the very SDK instance they use, with the events it really captured. */
async function page(path: string) {
  const { default: posthog } = await import("posthog-js");
  const captured: string[] = [];
  // Listens from start-up on: the SDK's event emitter is set up by init().
  const init = posthog.init.bind(posthog);
  vi.spyOn(posthog, "init").mockImplementation((...args: Parameters<typeof posthog.init>) => {
    const instance = init(args[0], { ...args[1], disable_external_dependency_loading: true });
    posthog.on("eventCaptured", (event: { event: string }) => void captured.push(event.event));
    return instance;
  });
  const capture = await import("@/lib/marketing/capture");
  const { AnalyticsConsent } = await import("@/components/global/AnalyticsConsent");
  const render = async (to: string) => {
    nav.pathname = to.split(/[?#]/, 1)[0];
    window.history.replaceState(null, "", to);
    await act(async () => root!.render(createElement(IntlProvider, intl, createElement(AnalyticsConsent))));
    await settle();
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await render(path);
  return { posthog, captured, capture, navigate: render };
}

async function otherTab(...writes: [key: string, value: string | null][]) {
  const events = writes.map(([key, value]) => {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    return new StorageEvent("storage", { key, newValue: value, storageArea: window.localStorage });
  });
  await act(async () => events.forEach((event) => window.dispatchEvent(event)));
  await settle();
}

// PostHog's durable copies from before it kept nothing on the device (entry address, referrer, campaign).
const LEGACY = JSON.stringify({ $initial_current_url: "https://resort.example/booking?utm_campaign=CODE-PRIVATE", $initial_referrer: "https://mail.example.com/PRIVATE" });
function seedLegacyStorage() {
  window.localStorage.setItem("ph_phc_test_posthog", LEGACY);
  window.sessionStorage.setItem("ph_phc_test_posthog", LEGACY);
  window.localStorage.setItem("ph_phc_test_session_registered_properties", LEGACY);
  document.cookie = `ph_phc_test_posthog=${encodeURIComponent(LEGACY)}; path=/`;
}
const legacyLeftovers = () => [...Object.keys(window.localStorage), ...Object.keys(window.sessionStorage), document.cookie]
  .filter((entry) => /ph_phc_test_(posthog|session_registered)/.test(entry));

// One page's life with the one real SDK instance (posthog-js is loaded once per test file).
it("lifts an opt-out the SDK saved earlier, ends opted out when another tab withdraws, and opts in afresh without an $opt_in event", async () => {
  // A returning guest: their last No left PostHog's saved opt-out, and they said Yes again where PostHog never loaded.
  window.localStorage.setItem(OPT_KEY, "0");
  window.localStorage.setItem("analytics-consent-v2", "yes");
  seedLegacyStorage(); // and copies an older SDK kept
  const { posthog, captured, capture, navigate } = await page("/");
  expect(legacyLeftovers()).toEqual([]);
  // Starting up alone would leave it opted out; it was opted in explicitly.
  expect(posthog.has_opted_in_capturing()).toBe(true);
  expect(captured).toEqual(["$pageview"]);
  expect(posthog.is_capturing()).toBe(true);
  const before = posthog.get_distinct_id();

  const requestsBeforeWithdrawal = requests.length;
  seedLegacyStorage(); // an older tab wrote its copy again
  await otherTab(["analytics-consent-v2", "no"], ["marketing-visitor", null]);
  expect(legacyLeftovers()).toEqual([]);
  expect(requests.slice(requestsBeforeWithdrawal)).toEqual([]);
  expect(posthog.has_opted_out_capturing()).toBe(true);
  expect(posthog.is_capturing()).toBe(false);
  // The opt-out is saved by the SDK, so a later start-up stays out too.
  expect(window.localStorage.getItem(OPT_KEY)).toBe("0");
  // The identity used before the withdrawal is gone.
  expect(posthog.get_distinct_id()).not.toBe(before);

  await navigate("/rooms/mossbell");
  posthog.capture("$pageview"); // even a direct call is refused now
  expect(captured).toEqual(["$pageview"]);

  await act(async () => capture.setConsent("yes"));
  await settle();
  expect(posthog.has_opted_in_capturing()).toBe(true);
  expect(posthog.is_capturing()).toBe(true);
  expect(posthog.get_distinct_id()).not.toBe(before);
  // One view of the page the guest is on, and no $opt_in event.
  expect(captured).toEqual(["$pageview", "$pageview"]);

  const performanceEvents: CaptureResult[] = [];
  posthog.on("eventCaptured", (event: CaptureResult) => {
    if (event.event === "guest_performance") performanceEvents.push(event);
  });
  const { captureGuestPerformance } = await import("@/lib/marketing/analytics");
  window.history.replaceState(null, "", "/rooms/mossbell?private=not-for-measurement");
  const sample = { metric: "tour_ready", entry: "tap", renderer: "three", durationMs: 616.4 } as const;
  const generation = capture.consentGeneration();
  beacon.mockClear();
  await captureGuestPerformance(sample, generation);
  expect(beacon).toHaveBeenCalledTimes(1);
  expect(performanceEvents).toHaveLength(1);
  expect(performanceEvents[0].properties).toEqual({
    token: "phc_test",
    distinct_id: posthog.get_distinct_id(),
    $process_person_profile: false,
    metric: "tour_ready",
    entry: "tap",
    renderer: "three",
    duration_ms: 616,
  });
  expect(JSON.stringify(performanceEvents)).not.toContain("not-for-measurement");

  await captureGuestPerformance({ ...sample, durationMs: Number.NaN }, generation);
  await captureGuestPerformance({ ...sample, durationMs: -1 }, generation);
  const checkout = { metric: "home_calendar_open", trigger: "check_out", durationMs: 21 } as const;
  await captureGuestPerformance(checkout, generation);
  expect(performanceEvents).toHaveLength(1);

  await navigate("/th/");
  await captureGuestPerformance(checkout, generation);
  expect(performanceEvents[1].properties).toEqual({
    token: "phc_test",
    distinct_id: posthog.get_distinct_id(),
    $process_person_profile: false,
    metric: "home_calendar_open",
    trigger: "check_out",
    duration_ms: 21,
  });

  beacon.mockClear();
  const inFlight = captureGuestPerformance(checkout, generation);
  await act(async () => capture.setConsent("no"));
  await inFlight;
  expect(beacon).not.toHaveBeenCalled();
  expect(performanceEvents).toHaveLength(2);

  // A page view goes out at once, through the beacon, with only its allowlisted fields: no query,
  // campaign value or session-entry copy of the address, and another site only as its origin.
  const events: CaptureResult[] = [];
  posthog.on("eventCaptured", (event: CaptureResult) => void events.push(event));
  const guest = await import("@/lib/marketing/guest-events");
  const { trackGuestEvent } = await import("@/lib/marketing/analytics");
  Object.defineProperty(document, "referrer", { value: "https://mail.example.com/inbox/7?q=x", configurable: true });
  await navigate("/booking?utm_campaign=CODE-PRIVATE&gclid=CLICK-PRIVATE&coupon=DCNT-PRIVATE&checkin=2026-12-01");
  beacon.mockClear();
  await act(async () => capture.setConsent("yes"));
  await settle();
  const wire = (await beaconEvents()).filter((event) => event.event === "$pageview");
  expect(wire).toHaveLength(1);
  expect(wire[0].properties.$current_url).toBe(`${window.location.origin}/booking`);
  expect(Object.keys(wire[0].properties).filter((key) => /utm|gclid|campaign|session_entry|referrer$|title|raw_user_agent/.test(key) && key !== "$referrer")).toEqual([]);
  expect(JSON.stringify(wire)).not.toMatch(/PRIVATE|inbox/);
  expect(Object.entries(window.localStorage).flatMap(([key, value]) => String(value).includes("PRIVATE") ? [key + "=" + String(value)] : [])).toEqual([]);
  // Moving on to a secret-link page before the SDK's old batching interval sends nothing more.
  const sentBefore = requests.length;
  await navigate("/booking/pay?bookingId=b1&token=SECRET-TOKEN");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 3_500)));
  expect(requests.slice(sentBefore)).toEqual([]);

  // A secret-link page sends nothing at all, even a direct call or a switched-on guest event.
  const seen = events.length;
  guest.setGuestCommerceAnalytics(true);
  await navigate("/th/booking/pay?bookingId=b1&token=SECRET-TOKEN");
  posthog.capture("$pageview");
  trackGuestEvent("qr_shown", { surface: "pay", method: "promptpay" });
  await settle();
  expect(events).toHaveLength(seen);

  // Typed guest events: only while switched on, only their checked fields, only under consent.
  await navigate("/rooms/mossbell");
  const guestEvents = () => events.filter((event) => event.event === "view_item").map((event) => event.properties);
  guest.setGuestCommerceAnalytics(false);
  trackGuestEvent("view_item", { surface: "public", itemKind: "stay", currency: "THB", locale: "en" });
  await settle();
  expect(guestEvents()).toEqual([]);
  guest.setGuestCommerceAnalytics(true);
  trackGuestEvent("view_item", { surface: "public", itemKind: "stay", currency: "THB", locale: "en" });
  trackGuestEvent("view_item", { surface: "public", currency: "thb" as "THB" });
  await settle();
  expect(guestEvents()).toEqual([{
    token: "phc_test", distinct_id: posthog.get_distinct_id(), $process_person_profile: false,
    surface: "public", item_kind: "stay", currency: "THB", locale: "en",
  }]);
  await act(async () => capture.setConsent("no"));
  trackGuestEvent("view_item", { surface: "public" });
  await settle();
  expect(guestEvents()).toHaveLength(1);
  expect(JSON.stringify(events)).not.toContain("SECRET-TOKEN");
  Reflect.deleteProperty(document, "referrer");
}, 20_000);

it("never asks for the measurement choice on a secret-link page", async () => {
  const { navigate } = await page("/booking/pay?bookingId=b1&token=SECRET-TOKEN");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await navigate("/th/trip/SECRET-TOKEN");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await navigate("/th/results/SECRET-TOKEN");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await navigate("/rooms/mossbell");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(requests).toEqual([]);
});

it("forgets PostHog's old stored copies on a page where the SDK never loads, keeping both choices", async () => {
  seedLegacyStorage();
  window.localStorage.setItem(OPT_KEY, "0");
  window.localStorage.setItem("analytics-consent-v2", "no");
  await page("/");
  expect(legacyLeftovers()).toEqual([]);
  expect(window.localStorage.getItem(OPT_KEY)).toBe("0");
  expect(window.localStorage.getItem("analytics-consent-v2")).toBe("no");
  expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage }) + document.cookie).not.toContain("PRIVATE");
  expect(requests).toEqual([]);
});
