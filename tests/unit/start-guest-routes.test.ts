import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isNotFound, isRedirect, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vitest";
import { locales } from "@/i18n/routing";
import { resortHighlights } from "@/components/home/HomeView";
import { bookingAccessParams, bookingFunnelProps, payPageProps } from "@/lib/booking/page-params";
import { experiencesSeo } from "@/lib/data/experiences";
import { getPublicMessages } from "@/lib/i18n/server-content";
import { servicesQuery } from "@/lib/services-query";
import type { PublicVilla } from "@/lib/villas";
import {
  chatQuery,
  guestHead,
  guestLocaleContext,
  guestSearch,
  loadStartChatData,
  loadStartHomeData,
  validateChatInput,
  validateGuestLocaleInput,
  validateServicesInput,
} from "@/start-app/guest/guest-route";
import { isSecretPath } from "@/start-app/guest/secret-route";

const routesDir = resolve(__dirname, "../../src/start-app/routes");

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

const villa = (overrides: Partial<PublicVilla> = {}): PublicVilla => ({
  id: "pool-villa",
  slug: "pool-villa",
  name: "Pool Villa",
  tagline: "",
  description: "",
  pricePerNight: 1_200_000,
  currency: "THB",
  maxGuests: 4,
  bedrooms: 2,
  bathrooms: 2,
  area: 180,
  images: [],
  amenities: [],
  tourRoomIds: [],
  directDiscountPercent: 0,
  ...overrides,
});

describe("guest route tree", () => {
  const expected: Record<string, string> = {
    "{-$locale}.account.tsx": "/{-$locale}/account",
    "{-$locale}.account.index.tsx": "/{-$locale}/account/",
    "{-$locale}.account.bookings.index.tsx": "/{-$locale}/account/bookings/",
    "{-$locale}.account.bookings.$bookingKey.tsx": "/{-$locale}/account/bookings/$bookingKey",
    "{-$locale}.account.invite.tsx": "/{-$locale}/account/invite",
    "{-$locale}.account.points.tsx": "/{-$locale}/account/points",
    "{-$locale}.account.settings.tsx": "/{-$locale}/account/settings",
    "{-$locale}.account.wallet.tsx": "/{-$locale}/account/wallet",
    "{-$locale}.index.tsx": "/{-$locale}/",
    "{-$locale}.booking.index.tsx": "/{-$locale}/booking/",
    "{-$locale}.booking.pay.tsx": "/{-$locale}/booking/pay",
    "{-$locale}.booking.success.tsx": "/{-$locale}/booking/success",
    "{-$locale}.chat.tsx": "/{-$locale}/chat",
    "{-$locale}.experiences.tsx": "/{-$locale}/experiences",
    "{-$locale}.faq.tsx": "/{-$locale}/faq",
    "{-$locale}.pay.$token.tsx": "/{-$locale}/pay/$token",
    "{-$locale}.privacy.tsx": "/{-$locale}/privacy",
    "{-$locale}.receipt.$token.tsx": "/{-$locale}/receipt/$token",
    "{-$locale}.services.tsx": "/{-$locale}/services",
    "{-$locale}.terms.tsx": "/{-$locale}/terms",
    "{-$locale}.results.$token.tsx": "/{-$locale}/results/$token",
    "{-$locale}.rooms.$id.tsx": "/{-$locale}/rooms/$id",
    "{-$locale}.trip.$token.tsx": "/{-$locale}/trip/$token",
    "{-$locale}.trip.index.tsx": "/{-$locale}/trip/",
  };

  it("maps every localized guest page to an optional-locale file route and has no catch-all", () => {
    const files = readdirSync(routesDir).filter((file) => file.startsWith("{-$locale}"));
    expect(files.sort()).toEqual(Object.keys(expected).sort());
    for (const [file, path] of Object.entries(expected)) {
      const source = readFileSync(resolve(routesDir, file), "utf8");
      expect(source).toContain(`createFileRoute("${path}")`);
      // Account children inherit the locale guard from the account layout.
      if (!path.startsWith("/{-$locale}/account/") && file !== "{-$locale}.rooms.$id.tsx") {
        // A route with its own path param (My trip) wraps the guard so its params keep their type.
        expect(source).toMatch(/beforeLoad: (guestLocaleContext,|\(\{ params, location \}\) => guestLocaleContext\(\{ params, location \}\))/);
      }
    }
    // A global or localized guest splat could swallow the root 404.
    // The separate /admin fallback preserves legacy staff redirects.
    expect(readdirSync(routesDir)).not.toContain("$.tsx");
    expect(files.some((file) => file.endsWith(".$.tsx"))).toBe(false);
  });

  it("treats exactly the old booking pay and success pages, private bill pay, My trip and the guest receipt as secret links, under every locale prefix", () => {
    const secret = ["{-$locale}.booking.pay.tsx", "{-$locale}.booking.success.tsx", "{-$locale}.pay.$token.tsx", "{-$locale}.trip.$token.tsx", "{-$locale}.receipt.$token.tsx", "{-$locale}.results.$token.tsx"];
    for (const [file, routePath] of Object.entries(expected)) {
      const path = routePath.replace("/{-$locale}", "").replace(/\$\w+/g, "x").replace(/(.)\/$/, "$1");
      for (const prefix of ["", "/th", "/zh-CN", "/en"]) {
        expect(isSecretPath(`${prefix}${path}`), `${prefix}${path}`).toBe(secret.includes(file));
      }
    }
    for (const file of secret) {
      const source = readFileSync(resolve(routesDir, file), "utf8");
      // No loader: a hover preload or a chat app's link preview reads nothing and changes nothing.
      expect(source, file).not.toMatch(/\bloader\s*:/);
      // A generic title only, no page-specific social card.
      expect(source, file).not.toContain("social:");
    }
  });

  it("loads only the Good to know and invite text for the booking page, once per locale, and provides it to the funnel", async () => {
    const source = readFileSync(resolve(routesDir, "{-$locale}.booking.index.tsx"), "utf8");
    // The invite banner and coupon note ride beside the Good to know text.
    expect(source).toMatch(/loadRouteMessagesServerFn\(\{ data: \{ locale: context\.guestLocale, group: "goodToKnow" \} \}\),\s*loadRouteMessagesServerFn\(\{ data: \{ locale: context\.guestLocale, group: "invite" \} \}\),/);
    expect(source).toMatch(/\},\s*staleTime: Infinity,/);
    expect(source).toMatch(/<RouteMessages messages=\{messages\}>\s*<BookingFunnel /);
    const { validateRouteMessagesInput } = await import("@/start-app/guest/route-messages");
    expect(validateRouteMessagesInput({ locale: "th", group: "goodToKnow" })).toEqual({ locale: "th", group: "goodToKnow" });
  });

  it("lets only the anonymous secret-link leaves skip Clerk, by the app router's own match", async () => {
    const { matchedRouteId } = await import("@/start-app/guest/route-match.server");
    const { ANONYMOUS_SECRET_ROUTES, secretLinkRequest } = await import("@/start-app/guest/secret-route");
    const decide = (path: string) => {
      const url = new URL(path, "https://resort.example");
      return [matchedRouteId(url.pathname), secretLinkRequest(url.pathname, url.search, matchedRouteId(url.pathname)).action];
    };
    expect([...ANONYMOUS_SECRET_ROUTES].sort()).toEqual(
      Object.entries(expected).filter(([file]) => file.endsWith(".booking.pay.tsx") || file.endsWith(".booking.success.tsx") || file.endsWith(".pay.$token.tsx") || file.endsWith(".trip.$token.tsx") || file.endsWith(".receipt.$token.tsx") || file.endsWith(".results.$token.tsx"))
        .map(([, id]) => id).concat("/partners/join/$token").sort());
    expect(decide("/booking/pay?token=t")).toEqual(["/{-$locale}/booking/pay", "skip-clerk"]);
    expect(decide("/th/booking/success/?token=t")).toEqual(["/{-$locale}/booking/success", "skip-clerk"]);
    // Repeated trailing slashes still reach the pay leaf, so Clerk is still skipped.
    expect(decide("/booking/pay//?token=t")).toEqual(["/{-$locale}/booking/pay", "skip-clerk"]);
    expect(decide("/zh-CN/booking/pay///?token=t")).toEqual(["/{-$locale}/booking/pay", "skip-clerk"]);
    // The staff splat wins over a locale-shaped guess: its secret-looking address gets a bare 404.
    expect(decide("/admin/booking/pay?token=t")).toEqual(["/admin/$", "not-found"]);
    // An encoded separator is read as a (mistyped) locale on the home page: a bare 404, without Clerk.
    expect(decide("/booking%2Fpay?token=t")).toEqual(["/{-$locale}/", "not-found"]);
    // My trip (W2a-1) and private bill pay (W1b-3) are anonymous secret-link leaves, in any locale and letter case.
    expect(decide("/th/trip/t")).toEqual(["/{-$locale}/trip/$token", "skip-clerk"]);
    expect(decide("/Trip/t/")).toEqual(["/{-$locale}/trip/$token", "skip-clerk"]);
    expect(decide("/th/pay/t")).toEqual(["/{-$locale}/pay/$token", "skip-clerk"]);
    expect(decide("/Pay/t/")).toEqual(["/{-$locale}/pay/$token", "skip-clerk"]);
    // Find my trip (W2a-2) is an ordinary public page: no secret in its address, so Clerk as usual.
    expect(decide("/trip")).toEqual(["/{-$locale}/trip/", "clerk"]);
    expect(decide("/th/trip/")).toEqual(["/{-$locale}/trip/", "clerk"]);
    // The guest receipt (Receipt on phone) is one too.
    expect(decide("/th/receipt/t")).toEqual(["/{-$locale}/receipt/$token", "skip-clerk"]);
    expect(decide("/Receipt/t/")).toEqual(["/{-$locale}/receipt/$token", "skip-clerk"]);
    // A partner's invite link is one too; the rest of the portal keeps Clerk.
    expect(decide("/partners/join/t")).toEqual(["/partners/join/$token", "skip-clerk"]);
    expect(decide("/Partners/Join/t/")).toEqual(["/partners/join/$token", "skip-clerk"]);
    expect(decide("/partners")[1]).toBe("clerk");
    expect(decide("/partners/settings")[1]).toBe("clerk");
    // No route yet: the private not-found page, without Clerk.
    expect(decide("/th/gift/t")).toEqual([undefined, "skip-clerk"]);
    // Staff pages, the staff receipt and guest accounts keep Clerk.
    expect(decide("/admin/receipt/k17abc")).toEqual(["/admin/receipt/$orderId", "clerk"]);
    expect(decide("/admin/today")).toEqual(["/admin/today", "clerk"]);
    expect(decide("/th/account/bookings")[1]).toBe("clerk");
    expect(decide("/th/chat?returnTo=%2Fbooking%2Fpay%3Ftoken%3Dt")[1]).toBe("strip");
  }, 60_000); // loads the whole generated route tree

  it("keeps Next-only modules and the Next app out of guest route sources", () => {
    const sources = [
      ...readdirSync(routesDir).filter((file) => file.startsWith("{-$locale}")).map((file) => resolve(routesDir, file)),
      resolve(__dirname, "../../src/start-app/guest/guest-route.ts"),
    ];
    for (const file of sources) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/from ["'](next(\/|["'])|next-intl|@clerk\/nextjs|@sentry\/nextjs|@\/app\/)/);
      expect(source, file).not.toMatch(/from ["']@\/lib\/server\/villas["']/);
    }
  });

  it("imports server reads only dynamically inside server functions", () => {
    for (const file of ["{-$locale}.index.tsx", "{-$locale}.chat.tsx", "{-$locale}.experiences.tsx", "{-$locale}.faq.tsx", "{-$locale}.services.tsx"]) {
      const source = readFileSync(resolve(routesDir, file), "utf8");
      expect(source).not.toMatch(/^import .*(villas\.server|lib\/server\/|react-start\/server)/m);
      expect(source).toMatch(/createServerFn\(\{ method: "GET" \}\)\s*\.validator\(/);
    }
  });
});

describe("guest locale resolution", () => {
  it("serves bare paths in English and every other locale under its prefix", () => {
    expect(guestLocaleContext({ params: {}, location: { href: "/booking" } })).toEqual({ guestLocale: "en" });
    for (const locale of locales.filter((value) => value !== "en")) {
      expect(guestLocaleContext({ params: { locale }, location: { href: `/${locale}/chat` } })).toEqual({ guestLocale: locale });
    }
  });

  it("redirects /en/... to the bare path with 308, keeping query and hash", () => {
    const error = thrown(() => guestLocaleContext({ params: { locale: "en" }, location: { href: "/en/booking?checkin=2026-12-01&mk=f1#x" } }));
    expect(isRedirect(error)).toBe(true);
    const { options } = error as { options: { href: string; statusCode: number } };
    expect(options).toMatchObject({ href: "/booking?checkin=2026-12-01&mk=f1#x", statusCode: 308 });
    const home = thrown(() => guestLocaleContext({ params: { locale: "en" }, location: { href: "/en" } }));
    expect((home as { options: { href: string } }).options.href).toBe("/");
  });

  it("throws a root-handled notFound for an unknown prefix", () => {
    for (const locale of ["xx", "zh-cn", "admin"]) {
      const error = thrown(() => guestLocaleContext({ params: { locale }, location: { href: `/${locale}` } }));
      expect(isNotFound(error)).toBe(true);
    }
  });
});

describe("guest search and metadata", () => {
  it("passes every string parameter through, including attribution", () => {
    expect(guestSearch({ coupon: "DCNT-F1-20", mk: "f1", guests: ["2", "3"], bad: 4, mixed: ["a", 1] }))
      .toEqual({ coupon: "DCNT-F1-20", mk: "f1", guests: ["2", "3"] });
  });

  it("overrides the root title and adds absolute social cards from the shell", () => {
    const messages = getPublicMessages("th");
    const matches = [
      { routeId: rootRouteId, loaderData: { locale: "th", messages, resort: "Auralis", site: "https://resort.example" } },
      { routeId: "/{-$locale}/experiences" },
    ];
    const head = guestHead(matches, (copy) => {
      const seo = experiencesSeo(copy);
      return { title: seo.title, description: seo.description, social: { title: seo.ogTitle, description: seo.description, image: seo.image } };
    });
    expect(head.meta[0]).toEqual({ title: messages.SEO.experiencesTitle });
    expect(head.meta).toContainEqual({ name: "description", content: messages.SEO.experiencesDescription });
    expect(head.meta).toContainEqual({ property: "og:site_name", content: "Auralis" });
    expect(head.meta).toContainEqual({ property: "og:image", content: "https://resort.example/experiences/hero-samui-experiences.png" });
    expect(head.meta).toContainEqual({ name: "twitter:image", content: "https://resort.example/experiences/hero-samui-experiences.png" });

    const booking = guestHead(matches, (copy) => ({ title: copy.SEO.bookingTitle }));
    expect(booking).toEqual({ meta: [{ title: messages.SEO.bookingTitle }] });
    expect(guestHead([], () => ({ title: "x" }))).toEqual({ meta: [] });
  });
});

describe("guest server function inputs", () => {
  it("accepts only supported locales", () => {
    expect(validateGuestLocaleInput({ locale: "ja" })).toEqual({ locale: "ja" });
    expect(() => validateGuestLocaleInput({ locale: "xx" })).toThrow();
    expect(() => validateGuestLocaleInput(null)).toThrow();
  });

  it("bounds chat parameters and ignores oversize values", () => {
    expect(chatQuery({ property: ["pool-villa", "other"], service: "thai-massage" })).toEqual({ property: "pool-villa", service: "thai-massage" });
    expect(chatQuery({ property: "", service: "x".repeat(201) })).toEqual({ property: undefined, service: undefined });
    expect(validateChatInput({ locale: "th", property: 3, service: "spa" })).toEqual({ locale: "th", property: undefined, service: "spa" });
  });

  it("re-applies the services page limits to RPC input", () => {
    expect(validateServicesInput({ query: "q".repeat(150), category: "Spa", cursor: 5, extra: "x" }))
      .toEqual({ category: "Spa", query: "q".repeat(100), cursor: undefined, categoryAfter: undefined });
    expect(servicesQuery({ q: ["a", "b"], category: "Spa" })).toEqual({ category: "Spa", query: undefined, cursor: undefined, categoryAfter: undefined });
  });
});

describe("guest server data", () => {
  const responseDeps = () => ({ setResponseHeader: vi.fn(), setResponseStatus: vi.fn() });
  const isUnavailable = (error: unknown): error is { retryAfterSeconds: number } =>
    error instanceof Error && error.name === "VillaUnavailableError";

  it("returns the live catalog villas for home, with no reviews (W9)", async () => {
    const deps = responseDeps();
    const getCatalog = vi.fn(async () => ({ villas: [villa()] }));
    const result = await loadStartHomeData("ko", { ...deps, getCatalog, isVillaUnavailableError: isUnavailable });
    expect(getCatalog).toHaveBeenCalledWith("ko");
    expect(result).toEqual({ status: "ok", data: { villas: [villa()] } });
    expect(deps.setResponseStatus).not.toHaveBeenCalled();
    expect(deps.setResponseHeader.mock.calls).toEqual([["x-shared-answer", "villas"]]);
  });

  it("reads the services behind the amenity prices beside the villas, and keeps no page that lacks them", async () => {
    const getCatalog = async () => ({ villas: [villa()] });
    const deps = responseDeps();
    const services = { "private-yoga": null };
    expect(await loadStartHomeData("en", { ...deps, getCatalog, getServices: async () => services, isVillaUnavailableError: isUnavailable }))
      .toEqual({ status: "ok", data: { villas: [villa()], services } });
    expect(deps.setResponseHeader.mock.calls).toEqual([["x-shared-answer", "villas"]]);

    const failed = responseDeps();
    expect(await loadStartHomeData("en", { ...failed, getCatalog, getServices: async () => null, isVillaUnavailableError: isUnavailable }))
      .toEqual({ status: "ok", data: { villas: [villa()] } });
    expect(failed.setResponseHeader).not.toHaveBeenCalled();
  });

  it("never offers saved villas from an outage for sharing", async () => {
    const deps = responseDeps();
    const getCatalog = async () => ({ villas: [], recovery: "read-error" });
    expect((await loadStartHomeData("en", { ...deps, getCatalog, isVillaUnavailableError: isUnavailable })).status).toBe("ok");
    expect(deps.setResponseHeader).not.toHaveBeenCalled();
  });

  it("answers a cold catalog outage with 503 Retry-After and other failures with 500", async () => {
    const unavailable = Object.assign(new Error("down"), { name: "VillaUnavailableError", retryAfterSeconds: 30 });
    const deps = responseDeps();
    expect(await loadStartHomeData("en", { ...deps, getCatalog: () => Promise.reject(unavailable), isVillaUnavailableError: isUnavailable }))
      .toEqual({ status: "unavailable", retryAfterSeconds: 30 });
    expect(deps.setResponseStatus).toHaveBeenCalledWith(503, "Service Unavailable");
    expect(deps.setResponseHeader).toHaveBeenCalledWith("Retry-After", "30");
    expect(deps.setResponseHeader).toHaveBeenCalledWith("Cache-Control", "no-store");

    const failing = responseDeps();
    expect(await loadStartHomeData("en", { ...failing, getCatalog: () => Promise.reject(new Error("boom")), isVillaUnavailableError: isUnavailable }))
      .toEqual({ status: "error" });
    expect(failing.setResponseStatus).toHaveBeenCalledWith(500, "Internal Server Error");
  });

  it("resolves chat service and villa context, omitting unknown or failed reads", async () => {
    const getVilla = vi.fn(async () => ({ page: { villa: villa({ name: "วิลล่า" }) } }));
    expect(await loadStartChatData({ locale: "th", property: "pool-villa", service: "spa" }, {
      getPublicService: async () => ({ slug: "spa", name: "Spa", price: 1 } as { slug: string; name: string }),
      getVilla,
    })).toEqual({ service: { slug: "spa", name: "Spa" }, property: { id: "pool-villa", name: "วิลล่า" } });
    expect(getVilla).toHaveBeenCalledWith("pool-villa", "th");

    expect(await loadStartChatData({ locale: "en", property: "gone", service: "missing" }, {
      getPublicService: async () => null,
      getVilla: () => Promise.reject(new Error("down")),
    })).toEqual({ service: null, property: null });

    const untouched = vi.fn();
    expect(await loadStartChatData({ locale: "en" }, { getPublicService: untouched, getVilla: untouched }))
      .toEqual({ service: null, property: null });
    expect(untouched).not.toHaveBeenCalled();
  });
});

describe("shared page rules", () => {
  it("maps booking links to funnel selections", () => {
    expect(bookingFunnelProps({ checkin: "2026-12-01", checkout: ["2026-12-04", "x"], guests: "2", unit: "pool-villa", property: "other", coupon: "DCNT", mk: "f1" }))
      .toEqual({
        initialCheckIn: "2026-12-01", initialCheckOut: "2026-12-04", initialNights: undefined, initialGuests: "2",
        initialAdults: undefined, initialChildren: undefined, initialProperty: "pool-villa", initialCoupon: "DCNT",
      });
    expect(bookingFunnelProps({ property: "garden" }).initialProperty).toBe("garden");
  });

  it("accepts both booking id/token spellings and the proposal switch", () => {
    expect(bookingAccessParams({ booking_id: "b1", bookingToken: "t1" })).toEqual({ bookingId: "b1", accessToken: "t1" });
    expect(bookingAccessParams({})).toEqual({ bookingId: "", accessToken: "" });
    expect(payPageProps({ proposal: "", bookingId: "b1" })).toEqual({ kind: "proposal", token: "" });
    expect(payPageProps({ bookingId: "b1", token: "t1", quoted: "1250000" }))
      .toEqual({ kind: "booking", bookingId: "b1", accessToken: "t1", quotedTotal: 1_250_000 });
    expect(payPageProps({ quoted: "12.5" })).toMatchObject({ quotedTotal: null });
  });

  it.each(["1", "deposit", "balance"])("preserves the service success marker %s on the appointment route", (paid) => {
    expect(payPageProps({ appointment_id: "a1", accessToken: "service-token", paid }))
      .toEqual({ kind: "appointment", appointmentId: "a1", accessToken: "service-token", paymentReturn: paid });
    expect(payPageProps({ appointmentId: "a1", token: "service-token" }))
      .toEqual({ kind: "appointment", appointmentId: "a1", accessToken: "service-token" });
    expect(payPageProps({ bookingId: "b1", token: "stay-token", paid })).toMatchObject({ kind: "booking" });
  });

  it("computes home highlights only from live data, with no rating claims (W9)", () => {
    const labels = getPublicMessages("en").Resort.highlights;
    expect(resortHighlights([villa()], labels)).toEqual([{ stat: "1", label: labels.villaTypes }]);
    expect(resortHighlights([
      villa({ directDiscountPercent: 1500 }),
      villa({ id: "b" }),
    ], labels)).toEqual([
      { stat: "2", label: labels.villaTypes },
      { stat: "15%", label: labels.directSavings },
    ]);
  });
});
