import { describe, expect, it, vi } from "vitest";
import { locales, localizeHref } from "@/i18n/routing";
import { buildChatHref } from "@/lib/chat/navigation";
import { isUntrackedPath } from "@/lib/marketing/capture";
import {
  GUEST_EVENT_NAMES, guestCommerceAnalyticsEnabled, guestEventPayload, guestEventProperties, setGuestCommerceAnalytics,
} from "@/lib/marketing/guest-events";
import { robotsDocument, sitemapEntries } from "@/lib/server/search-index";
import { setStartEntries } from "./start-entries.fixture";
import {
  isSecretPath, privateResponses, redactSecretPath, redactSecretText, SECRET_PATH_PREFIXES, secretLinkRequest, secretRoutePolicy,
} from "@/start-app/guest/secret-route";

const PRIVATE = { "cache-control": "private, no-store, max-age=0", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow, noarchive" };

const clerk = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@clerk/tanstack-react-start/server", () => ({
  clerkMiddleware: () => ({ options: { server: (args: { pathname: string; next: () => unknown }) => {
    clerk.calls.push(args.pathname);
    return args.next();
  } } }),
}));
// start.ts matches paths with the app router; here that is the fixture's router, as Start serves it.
const app = vi.hoisted(() => ({ getRouter: null as null | (() => unknown) }));
vi.mock("@/start-app/router", () => ({ getRouter: () => app.getRouter!() }));

// The real Start pipeline (vitest.config.ts aliases Start's virtual entries to the fixture): this app's
// start.ts and a small route tree with ordinary pages, a staff splat, a route-level redirect and a
// failing loader.
async function installAppStart() {
  const { createElement } = await import("react");
  const { createRootRoute, createRoute, createRouter, Outlet, redirect } = await import("@tanstack/react-router");
  const { startInstance } = await import("@/start-app/start");
  const root = createRootRoute({ component: () => createElement(Outlet), notFoundComponent: () => createElement("p", null, "404") });
  const page = (path: string, options: object = {}) =>
    createRoute({ getParentRoute: () => root, path, component: () => createElement("main", null, path), ...options });
  const routeTree = root.addChildren([
    page("/{-$locale}/booking/pay", {
      loaderDeps: ({ search }: { search: Record<string, unknown> }) => ({ fail: search.fail }),
      loader: ({ deps }: { deps: { fail?: unknown } }) => { if (deps.fail) throw new Error("loader failed"); },
    }),
    page("/{-$locale}/booking/success", { beforeLoad: () => { throw redirect({ href: "/booking/pay?bookingId=b1&token=s3cret", statusCode: 307 }); } }),
    page("/{-$locale}/trip/$token"),
    page("/{-$locale}/rooms/$id"),
    page("/{-$locale}/chat"),
    page("/admin/$"),
  ]);
  app.getRouter = () => createRouter({ routeTree });
  setStartEntries({ getRouter: app.getRouter, startInstance });
}

describe("request boundary (real Start pipeline)", () => {
  async function serve(path: string, method = "GET") {
    await installAppStart();
    const { createServerEntry, createStartHandler, defaultStreamHandler } = await import("@tanstack/react-start/server");
    const entry = privateResponses(createServerEntry({ fetch: createStartHandler(defaultStreamHandler) }));
    const response = await entry.fetch(new Request(`https://resort.example${path}`, { method, headers: { accept: "text/html" } }));
    const privacy = Object.fromEntries(Object.keys(PRIVATE).map((name) => [name, response.headers.get(name)]));
    return { response, privacy };
  }

  it("answers privately for every outcome of a secret path", async () => {
    for (const [path, status, method] of [
      ["/booking/pay?bookingId=b1&token=s3cret", 200, "GET"],
      ["/th/booking/pay?bookingId=b1&token=s3cret", 200, "HEAD"],
      ["//booking/pay?token=s3cret", 308, "GET"], // Start's own early redirect, before any middleware
      ["/trip/%E0%A4%A", 400, "GET"], // Start's own malformed-escape answer
      ["/%74rip/example-grant%", 400, "GET"], // an encoded prefix and a malformed secret together
      ["/en/booking/pay?token=s3cret", 307, "GET"], // locale redirect from the site middleware
      ["/booking/success?token=s3cret", 307, "GET"], // route-level redirect
      ["/th/booking/pay?token=s3cret&fail=1", 500, "GET"], // failing loader
      ["/th/pay/s3cret", 404, "GET"], // no route yet: the router's not-found page
      ["/admin/booking/pay?token=s3cret", 404, "GET"], // another route would answer: a bare 404
    ] as const) {
      const { response, privacy } = await serve(path, method);
      expect(response.status, path).toBe(status);
      expect(privacy, path).toEqual(PRIVATE);
      expect(response.headers.get("link") ?? "", path).not.toContain("s3cret");
      expect(response.headers.get("location") ?? "", path).not.toMatch(/clerk/i);
    }
  });

  it("answers privately when the server entry itself throws", async () => {
    const response = await privateResponses({ fetch: () => { throw new Error("boom"); } }).fetch(new Request("https://resort.example/th/trip/s3cret"));
    expect(response.status).toBe(500);
    expect(Object.fromEntries(Object.keys(PRIVATE).map((name) => [name, response.headers.get(name)]))).toEqual(PRIVATE);
  });

  it("answers privately when Nitro's h3 rejects a malformed secret path before Start runs", async () => {
    const { H3 } = await import("nitro/h3");
    const { default: nitroErrors } = await import("@/start-app/nitro-errors");
    // Nitro's built-in answer, as in production: JSON, with no privacy headers of its own.
    const defaultHandler = (error: { status: number }) => ({ status: error.status, headers: { "content-type": "application/json" }, body: { error: true } });
    const nitro = new H3({ onError: (error, event) => nitroErrors(error, event, { defaultHandler }) });
    nitro.get("/**", () => "page");
    for (const [path, privacy] of [
      ["/trip/s3cret%", PRIVATE],
      ["/%74rip/s3cret%", PRIVATE],
      ["/rooms/pool-villa%", { "cache-control": null, "referrer-policy": null, "x-robots-tag": null }], // public: falls through (no private headers)
    ] as const) {
      const response = await nitro.fetch(new Request(`https://resort.example${path}`));
      expect(response.status, path).toBe(400);
      expect(Object.fromEntries(Object.keys(PRIVATE).map((name) => [name, response.headers.get(name)])), path).toEqual(privacy);
    }

    // Malformed Host port (e.g. `:99999`): URL parsing throws, so nitro-errors fails closed with private headers.
    const badPortEvent = { req: { url: "http://resort.example:99999/trip/s3cret%" } } as Parameters<typeof nitroErrors>[1];
    const badPortResponse = await nitroErrors({ status: 400 } as never, badPortEvent, { defaultHandler: defaultHandler as never });
    expect(badPortResponse).toBeInstanceOf(Response);
    expect(badPortResponse!.status).toBe(400);
    expect(Object.fromEntries(Object.keys(PRIVATE).map((name) => [name, badPortResponse!.headers.get(name)]))).toEqual(PRIVATE);
  });

  it("keeps Clerk away from every secret URL, by the router's own match, and on every other page", async () => {
    clerk.calls.length = 0;
    for (const path of [
      "/booking/pay?token=s3cret", "/ZH-cn/Booking/Pay/?token=s3cret", "/booking/pay//?token=s3cret", // the pay route
      "/th/trip/s3cret", "/TRIP/s3cret/", // My trip (W2a-1)
      "/th/receipt/s3cret", "/results/s3cret", "/booking%2Fpay?token=s3cret", // no route: the not-found page
    ]) {
      const { response, privacy } = await serve(path);
      expect(response.status, path).not.toBe(500);
      expect(privacy, path).toEqual(PRIVATE);
    }
    expect(clerk.calls).toEqual([]);

    // A secret-looking path the staff splat would answer: neither Clerk nor the staff route sees it.
    const staffLookalike = await serve("/admin/booking/pay?token=s3cret");
    expect(await staffLookalike.response.text()).toBe("404");
    expect(clerk.calls).toEqual([]);

    for (const path of ["/admin/booking?from=nav", "/rooms/pool-villa?checkin=2027-01-02", "/th/chat?returnTo=%2Frooms%2Fpool-villa"]) await serve(path);
    expect(clerk.calls).toEqual(["/admin/booking", "/rooms/pool-villa", "/th/chat"]);
    // The same villa page without a query is one shared copy (shared-pages.test.ts), so it needs no session.
    const { response, privacy } = await serve("/rooms/pool-villa");
    expect(clerk.calls).toHaveLength(3);
    expect(response.status).toBe(200);
    expect(privacy["referrer-policy"]).toBeNull();
    expect(privacy["x-robots-tag"]).toBeNull();
    expect(response.headers.get("link")).toContain('hreflang="th"');
  });

  it("sends an older chat link that points at a secret page back to the chat without it, before Clerk", async () => {
    clerk.calls.length = 0;
    const { response, privacy } = await serve(`/th/chat?returnTo=${encodeURIComponent("/booking/pay?bookingId=b1&token=s3cret")}&property=pool-villa`);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("/th/chat?property=pool-villa");
    expect(privacy).toEqual(PRIVATE);
    expect(clerk.calls).toEqual([]);
  });

  it("decides from the router's match: anonymous route, not-found page, another route, or an ordinary page", () => {
    expect(secretLinkRequest("/booking/pay", "?token=t", "/{-$locale}/booking/pay")).toEqual({ action: "skip-clerk" });
    // The router's match wins over the path's shape, both ways.
    expect(secretLinkRequest("/xx-longer/booking/success", "", "/{-$locale}/booking/success")).toEqual({ action: "skip-clerk" });
    expect(secretLinkRequest("/admin/booking/pay", "?token=t", "/admin/$")).toEqual({ action: "not-found" });
    expect(secretLinkRequest("/th/trip/t", "", undefined)).toEqual({ action: "skip-clerk" });
    expect(secretLinkRequest("/admin/receipt/k1", "", "/admin/receipt/$orderId")).toEqual({ action: "clerk" });
    expect(secretLinkRequest("/chat", "?returnTo=%2F%74rip%2Ft&property=v&returnTo=%2Frooms", "/{-$locale}/chat"))
      .toEqual({ action: "strip", location: "/chat?property=v&returnTo=%2Frooms" });
    expect(secretLinkRequest("/chat", "?returnTo=https%3A%2F%2Fresort.example%2Fbooking%2Fpay%3Ftoken%3Dt", "/{-$locale}/chat"))
      .toEqual({ action: "strip", location: "/chat" });
    expect(secretLinkRequest("/chat", "?returnTo=%2Frooms%2Fpool-villa", "/{-$locale}/chat")).toEqual({ action: "clerk" });
  });
});

describe("secret route policy", () => {
  it("classifies the old booking pay and success links and every new secret-link page, under any locale", () => {
    const cases: [string, string][] = [
      ["/booking/pay", "/booking/pay"],
      ["/th/booking/success", "/booking/success"],
      ["/zh-CN/booking/pay/", "/booking/pay"],
      ["/pay/abc123", "/pay/$token"],
      ["/ru/trip/abc123", "/trip/$token"],
      ["/receipt/abc123", "/receipt/$token"],
      ["/results/abc123", "/results/$token"],
      ["/th/Results/abc123/", "/results/$token"],
      ["/gift/abc123", "/gift/$token"],
      ["/villa/abc123", "/villa/$token"],
      ["/menu/abc123", "/menu/$token"],
      ["/ja/pay/abc123/return", "/pay/$token"],
      ["/partners/join/abc123", "/partners/join/$token"],
      ["/Partners//Join/abc123/", "/partners/join/$token"],
    ];
    for (const [path, template] of cases) {
      expect(secretRoutePolicy(path), path).toEqual({ kind: "secret", routeTemplate: template, headers: PRIVATE });
    }
  });

  it("matches the way the router does: any case, encoding, doubled slashes and mistyped locales", () => {
    for (const path of ["/BOOKING/Pay", "/booking%2Fpay", "//trip//abc", "/Trip/ABC/", "/xx/trip/abc", "/en-us/pay/abc", "/bo%6Fking/success", "/booking/pay?token=x#y",
      // One malformed escape never hides the rest; the old pay paths take any first segment, as the router does.
      "/%74rip/example-grant%", "/%E0%A4%A/booking/pay", "/admin/booking/pay", "/not-a-locale/booking/success"]) {
      expect(isSecretPath(path), path).toBe(true);
    }
  });

  it("leaves public pages alone, including the staff receipt and pages that only share a prefix", () => {
    for (const path of ["/", "/booking", "/th/booking", "/trip", "/th/trip/", "/gifts", "/gifts/abc", "/rooms/pay", "/rooms/trip",
      "/admin/receipt/k17abc", "/admin/receipt", "/api/pay/x", "/chat", "/display", "/services", "/payment/x", "/%E0%A4%A",
      "/a/b/booking/pay", "/booking/pay/x", "/not-a-locale/trip/abc", "/partners", "/partners/join", "/partners/settings", "/partners/joined/abc"]) {
      expect(secretRoutePolicy(path), path).toEqual({ kind: "public", routeTemplate: null, headers: {} });
    }
  });

  it("hands out its own copy of the headers", () => {
    const policy = secretRoutePolicy("/trip/abc");
    policy.headers["x-robots-tag"] = "all";
    expect(secretRoutePolicy("/trip/abc").headers).toEqual(PRIVATE);
  });

  it("redacts a secret page to its template and leaves other paths as they were", () => {
    expect(redactSecretPath("/th/booking/pay?bookingId=b1&token=t1")).toBe("/booking/pay");
    expect(redactSecretPath("/trip/s3cret#items")).toBe("/trip/$token");
    expect(redactSecretPath("/rooms/pool-villa?checkin=2026-12-01")).toBe("/rooms/pool-villa?checkin=2026-12-01");
    expect(redactSecretText("from /th/gift/s3cret to /booking/success?bookingId=b1&token=t1"))
      .toBe("from /gift/$token to /booking/success");
    // Colon-prefixed paths, schemeless hosts, fragment paths, and invalid-port URLs still redact.
    expect(redactSecretText("url:/trip/s3cret and href:/th/pay/s3cret?x=1"))
      .toBe("url:/trip/$token and href:/pay/$token");
    expect(redactSecretText("opened resort.example/trip/s3cret and sub.resort.example:3000/th/booking/pay?token=s3cret"))
      .toBe("opened resort.example/trip/$token and sub.resort.example:3000/booking/pay");
    expect(redactSecretText("at https://r.example/#/trip/s3cret and https://r.example/en#/th/pay/s3cret?x=1"))
      .toBe("at https://r.example/#/trip/$token and https://r.example/en#/pay/$token");
    expect(redactSecretText("bad port http://resort.example:99999/trip/s3cret%"))
      .toBe("bad port http://resort.example:99999/trip/$token");
    // Public schemeless paths, file paths and non-secret fragments stay intact.
    expect(redactSecretText("resort.example/rooms/pool-villa and src/components/pay/StayPayMethods.tsx and https://r.example/#top"))
      .toBe("resort.example/rooms/pool-villa and src/components/pay/StayPayMethods.tsx and https://r.example/#top");
  });
});

/** Google's robots.txt matching: the longest matching rule wins, Allow on a tie, and `*` matches anything. */
function robotsAllows(path: string) {
  const { allow, disallow } = robotsDocument().rules;
  const rules = [{ allow: true, pattern: allow }, ...disallow.map((pattern) => ({ allow: false, pattern }))];
  const matches = (pattern: string) =>
    new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}`).test(path);
  const [best] = rules.filter((rule) => matches(rule.pattern))
    .sort((a, b) => b.pattern.length - a.pattern.length || Number(b.allow) - Number(a.allow));
  return best?.allow ?? true;
}

describe("search engines", () => {
  it("blocks exactly the secret-link pages, never a public lookalike", () => {
    for (const path of ["/trip/abc", "/th/trip/abc", "/zh-CN/menu/abc", "/pay/abc", "/receipt/abc", "/results/abc", "/th/results/abc", "/ko/gift/abc", "/villa/abc", "/booking/pay", "/ru/booking/success", "/partners/join/abc"]) {
      expect(robotsAllows(path), path).toBe(false);
    }
    for (const path of ["/", "/rooms/pay", "/rooms/pay/", "/th/rooms/trip/", "/trip", "/results", "/gifts", "/th/gifts/abc", "/menu", "/booking", "/payment/abc", "/partners", "/partners/settings"]) {
      expect(robotsAllows(path), path).toBe(true);
    }
  });

  it("keeps every secret-link page out of robots and the sitemap, bare and localized", () => {
    const { disallow } = robotsDocument().rules;
    for (const prefix of SECRET_PATH_PREFIXES) {
      expect(disallow).toContain(`${prefix}/`);
      for (const locale of locales.filter((value) => value !== "en")) expect(disallow).toContain(`/${locale}${prefix}/`);
    }
    expect(disallow.filter((rule) => rule.includes("*") && !rule.includes("/booking/") && !rule.includes("/chat"))).toEqual([]);
    expect(disallow).toEqual(expect.arrayContaining(["/booking/pay", "/booking/success", "/*/booking/pay", "/*/booking/success"]));
    // "Find my trip" and the gift shop stay crawlable.
    expect(disallow).not.toContain("/trip");
    expect(disallow).not.toContain("/gift");

    const urls = sitemapEntries(["pool-villa", "pay"]).map(({ url }) => new URL(url).pathname);
    expect(urls.filter(isSecretPath)).toEqual([]);
    expect(urls).toContain("/rooms/pay");
    expect(urls.filter((path) => path.endsWith("/rooms/pool-villa"))).toHaveLength(locales.length);
  });

  it("lists /faq in every locale only while the guestFaq switch is on, and leaves it out when Settings can't be read", async () => {
    const faqPaths = (urls: string[]) => urls.map((url) => new URL(url).pathname).filter((path) => /^(\/[^/]+)?\/faq$/.test(path));
    expect(faqPaths(sitemapEntries([]).map(({ url }) => url))).toEqual([]);
    expect(faqPaths(sitemapEntries([], { includeFaq: true }).map(({ url }) => url))).toHaveLength(locales.length);

    const profile = { current: null as null | { guestFaq?: boolean } };
    vi.doMock("@/start-app/villas.server", () => ({ getStartVillaSlugs: async () => ["pool-villa"] }));
    vi.doMock("@/lib/server/convex-read", () => ({
      readConvex: async (operation: (client: { query: () => Promise<unknown> }) => Promise<unknown>) =>
        profile.current ? operation({ query: async () => profile.current }) : null,
    }));
    try {
      const { Route } = await import("@/start-app/routes/sitemap[.]xml");
      const get = (Route.options as unknown as { server: { handlers: { GET: () => Promise<Response> } } }).server.handlers.GET;
      const sitemapFaq = async () => faqPaths([...(await (await get()).text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]));
      profile.current = { guestFaq: true };
      expect(await sitemapFaq()).toEqual(locales.map((locale) => localizeHref("/faq", locale)));
      profile.current = { guestFaq: false };
      expect(await sitemapFaq()).toEqual([]);
      profile.current = {};
      expect(await sitemapFaq()).toEqual([]);
      profile.current = null; // failed or timed-out read
      expect(await sitemapFaq()).toEqual([]);
    } finally {
      vi.doUnmock("@/start-app/villas.server");
      vi.doUnmock("@/lib/server/convex-read");
    }
  });
});

describe("measurement and capture", () => {
  it("never measures, asks on or captures from a secret-link page", () => {
    for (const path of ["/booking/pay", "/th/booking/success", "/trip/abc", "/ko/menu/abc"]) {
      expect(isUntrackedPath(path), path).toBe(true);
    }
    for (const path of ["/", "/booking", "/th/rooms/pool-villa", "/trip"]) {
      expect(isUntrackedPath(path), path).toBe(false);
    }
  });

  it("leaves a secret page's address out of the chat link", () => {
    expect(buildChatHref({ locale: "th", pathname: "/th/booking/pay", search: "bookingId=b1&token=t1" })).toBe("/th/chat");
    expect(buildChatHref({ locale: "en", pathname: "/trip/s3cret", propertySlug: "pool-villa" })).toBe("/chat?property=pool-villa");
    expect(buildChatHref({ locale: "en", pathname: "/booking", search: "unit=pool-villa" })).toBe("/chat?returnTo=%2Fbooking%3Funit%3Dpool-villa");
  });
});

describe("typed guest events", () => {
  it("keeps only enumerated fields and refuses anything else", () => {
    expect(guestEventPayload("select_pay_method", { surface: "pay", itemKind: "stay", method: "transfer", currency: "THB", locale: "th" }))
      .toEqual({ surface: "pay", item_kind: "stay", method: "transfer", currency: "THB", locale: "th" });
    expect(guestEventPayload("view_item", { surface: "public" })).toEqual({ surface: "public" });
    // Extra keys never survive, whatever a caller spreads in.
    expect(guestEventProperties("qr_shown", { surface: "pay", email: "guest@example.com", token: "s3cret", $current_url: "https://x" }))
      .toEqual({ surface: "pay" });

    const refused: [unknown, Record<string, unknown>][] = [
      ["page_view", { surface: "public" }],
      ["view_item", {}],
      ["view_item", { surface: "home" }],
      ["view_item", { surface: "public", item_kind: "Villa Mossbell" }],
      ["select_pay_method", { surface: "pay", method: "cash" }],
      ["payment_succeeded", { surface: "pay", currency: "thb" }],
      ["payment_succeeded", { surface: "pay", currency: "THB1" }],
      ["payment_succeeded", { surface: "pay", currency: "XYZ" }],
      ["payment_succeeded", { surface: "pay", currency: "ABC" }],
      ["view_item", { surface: "public", locale: "zh-cn" }],
      ["view_item", { surface: "public", item_kind: 3 }],
    ];
    for (const [name, properties] of refused) expect(guestEventProperties(name, properties), JSON.stringify([name, properties])).toBeNull();
    expect(GUEST_EVENT_NAMES).toEqual([
      "view_item", "begin_checkout", "add_to_trip", "select_pay_method", "qr_shown", "payment_succeeded", "payment_failed", "review_link_opened",
    ]);
  });

  it("is switched off until the owner's setting turns it on", () => {
    expect(guestCommerceAnalyticsEnabled()).toBe(false);
    setGuestCommerceAnalytics(true);
    expect(guestCommerceAnalyticsEnabled()).toBe(true);
    setGuestCommerceAnalytics("yes" as unknown as boolean);
    expect(guestCommerceAnalyticsEnabled()).toBe(false);
  });
});
