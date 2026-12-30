import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultLocale, isLocale, locales, localizeHref } from "@/i18n/routing";
import { requestLanguage } from "@/start-app/locale-preference";
import { privateResponses } from "@/start-app/guest/secret-route";
import { clearSharedPages } from "@/start-app/shared-page-cache.server";
import {
  isSharedPageRequest, SHARED_ANSWER_HEADER, sharedPageEdgeRoutes, sharedResponses, type EdgeRoute, type SharedContent,
} from "@/start-app/shared-pages";
import { markShellAnswer } from "@/start-app/guest/shell-data";
import { setStartEntries } from "./start-entries.fixture";

const clerk = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@clerk/tanstack-react-start/server", () => ({
  clerkMiddleware: () => ({ options: { server: async (args: { pathname: string; next: () => Promise<{ response: Response }> }) => {
    clerk.calls.push(args.pathname);
    const result = await args.next();
    result.response.headers.set("x-clerk-auth-status", "signed-in");
    return result;
  } } }),
}));
const app = vi.hoisted(() => ({ getRouter: null as null | (() => unknown) }));
vi.mock("@/start-app/router", () => ({ getRouter: () => app.getRouter!() }));
const purge = vi.hoisted(() => vi.fn<(tag: string) => Promise<void>>());
vi.mock("@vercel/functions", () => ({ dangerouslyDeleteByTag: purge, waitUntil: vi.fn() }));

const site = "https://resort.example";
const PRIVATE = "private, no-store, max-age=0";
const PAGES = ["/", "/services", "/experiences", "/terms", "/privacy", "/trip", "/rooms/pool-villa"];

describe("which requests may share an answer", () => {
  it("lists the public pages in every language", () => {
    for (const page of PAGES) for (const locale of locales) {
      const path = localizeHref(page, locale);
      expect(isSharedPageRequest(new Request(site + path)), path).toBe(true);
      expect(isSharedPageRequest(new Request(site + path, { method: "HEAD" })), path).toBe(true);
    }
  });

  it.each([
    "/en", "/en/services", "/xx/services", "/booking", "/booking/pay?bookingId=b1&token=t", "/trip/s3cret", "/th/trip/s3cret",
    "/pay/s3cret", "/receipt/s3cret", "/account", "/administrator", "/admin?tab=team", "/admin/stock/balances?branch=b1", "/chat", "/faq", "/sign-in", "/rooms/a/b",
    "/?tour=1", "/rooms/pool-villa?tour=1", "/services?q=spa", "/?fbclid=1", "/api/health",
  ])("never shares %s", (path) => {
    expect(isSharedPageRequest(new Request(site + path))).toBe(false);
  });

  it("lists every staff shell, which holds no one's data", () => {
    for (const path of ["/admin", "/admin/today", "/admin/stock/balances", "/admin/customers/j57abc", "/admin/customers/visit/phone:1234"]) {
      expect(isSharedPageRequest(new Request(site + path)), path).toBe(true);
    }
  });

  it("never shares a form post", () => {
    expect(isSharedPageRequest(new Request(site + "/services", { method: "POST" }))).toBe(false);
  });
});

describe("caching headers on the final answer", () => {
  async function answer(path: string, mark: string | null, {
    clearable = true, status = 200, request = {}, headers = {},
  }: { clearable?: boolean; status?: number; request?: RequestInit; headers?: Record<string, string> } = {}) {
    const entry = sharedResponses({
      fetch: () => new Response("page", { status, headers: {
        "cache-control": PRIVATE, ...(mark === null ? {} : { [SHARED_ANSWER_HEADER]: mark }), ...headers,
      } }),
    }, { clearable: () => clearable });
    const response = await entry.fetch(new Request(site + path, request));
    expect(response.headers.has(SHARED_ANSWER_HEADER)).toBe(false);
    expect(await response.text()).toBe("page");
    return response.headers;
  }
  const isPrivate = (headers: Headers) => {
    expect(headers.get("cache-control")).toBe(PRIVATE);
    expect(headers.has("vercel-cdn-cache-control")).toBe(false);
    expect(headers.has("vercel-cache-tag")).toBe(false);
  };

  it.each<[SharedContent, boolean, number]>([
    ["villas", true, 86_400], ["services", true, 86_400], ["villas", false, 3_600], ["services", false, 3_600],
    // Nothing clears a settings change, and only a deployment changes the text.
    ["settings", true, 3_600], ["static", false, 604_800],
  ])("keeps %s (clearable: %s) for %i s behind a fresh minute", async (content, clearable, stale) => {
    const headers = await answer("/th/rooms/pool-villa", content, { clearable });
    expect(headers.get("vercel-cdn-cache-control")).toBe(`max-age=60, stale-while-revalidate=${stale}`);
    expect(headers.get("vercel-cache-tag")).toBe(content);
    expect(headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
  });

  it("stays private when the loader did not mark it, or the final answer is not a plain page", async () => {
    isPrivate(await answer("/", null));
    isPrivate(await answer("/", "unknown"));
    for (const status of [307, 404, 500, 503]) isPrivate(await answer("/", "villas", { status }));
    isPrivate(await answer("/", "villas", { headers: { "set-cookie": "NEXT_LOCALE=th" } }));
    isPrivate(await answer("/", "villas", { request: { headers: { authorization: "Bearer x" } } }));
    for (const path of ["/?mk=a", "/booking", "/account", "/th/trip/s3cret"]) isPrivate(await answer(path, "static"));
  });

  it.each([["x-shared-answer-held", "contacts"]])("stays private when the shell holds it back, whatever the page marked", async (name, value) => {
    for (const mark of ["villas", "static", null]) isPrivate(await answer("/", mark, { headers: { [name]: value } }));
  });

  it("is held back by a guest shell without current contacts, and marked by one with them on a data call", () => {
    const sent = (auth: boolean, current: boolean, rpc: boolean) => {
      const headers: [string, string][] = [];
      markShellAnswer({ auth }, current, rpc, (name, value) => { headers.push([name, value]); });
      return headers;
    };
    expect(sent(false, false, false)).toEqual([["x-shared-answer-held", "contacts"]]);
    expect(sent(false, false, true)).toEqual([["x-shared-answer-held", "contacts"]]);
    expect(sent(false, true, true)).toEqual([[SHARED_ANSWER_HEADER, "settings"]]);
    // A document is marked by its page; a sign-in page is never shared.
    expect(sent(false, true, false)).toEqual([]);
    expect(sent(true, true, true)).toEqual([]);
  });

  it("stores a staff shell without the trace tags an error reporter adds per request", async () => {
    const tags = '<meta name="sentry-trace" content="a-b-0"/><meta name="baggage" content="sentry-trace_id=a"/>';
    for (const [path, html] of [["/admin/today", "<head></head>"], ["/services", `<head>${tags}</head>`]] as const) {
      const entry = sharedResponses({
        fetch: () => new Response(`<head>${tags}</head>`, { headers: { [SHARED_ANSWER_HEADER]: "static", "content-length": "999" } }),
      }, { clearable: () => true });
      const response = await entry.fetch(new Request(site + path));
      expect(await response.text(), path).toBe(html);
      expect(response.headers.get("vercel-cache-tag"), path).toBe("static");
    }
  });

  it("shares the browser's own data call without the caller's sign-in notes, and no other caller's", async () => {
    const path = "/_serverFn/abc?payload=1";
    const shared = await answer(path, "villas", { request: { headers: { "x-tsr-serverfn": "true" } }, headers: { "x-clerk-auth-status": "signed-in" } });
    expect(shared.get("vercel-cache-tag")).toBe("villas");
    expect([...shared.keys()].filter((name) => name.startsWith("x-clerk"))).toEqual([]);
    isPrivate(await answer(path, "villas"));
    isPrivate(await answer(path, "villas", { request: { method: "POST", headers: { "x-tsr-serverfn": "true" } } }));
  });
});

describe("request boundary (real Start pipeline)", () => {
  async function serve(path: string, headers: Record<string, string> = {}) {
    const { createElement } = await import("react");
    const { createRootRoute, createRoute, createRouter, Outlet } = await import("@tanstack/react-router");
    const { createServerEntry, createStartHandler, defaultStreamHandler, setResponseHeader } = await import("@tanstack/react-start/server");
    const { startInstance } = await import("@/start-app/start");
    const root = createRootRoute({ component: () => createElement(Outlet) });
    const page = (route: string) => createRoute({
      getParentRoute: () => root, path: route, component: () => createElement("main", null, route),
      loader: () => { setResponseHeader(SHARED_ANSWER_HEADER, "villas"); },
    });
    const routeTree = root.addChildren([page("/{-$locale}/"), page("/{-$locale}/rooms/$id"), page("/{-$locale}/booking"), page("/admin/today")]);
    app.getRouter = () => createRouter({ routeTree });
    setStartEntries({ getRouter: app.getRouter, startInstance });
    const entry = privateResponses(sharedResponses(
      createServerEntry({ fetch: createStartHandler(defaultStreamHandler) }), { clearable: () => true },
    ));
    clerk.calls = [];
    const response = await entry.fetch(new Request(site + path, { headers: { accept: "text/html", ...headers } }));
    return { response, clerk: clerk.calls, tag: response.headers.get("vercel-cache-tag") };
  }

  it("serves a shared page without Clerk or a cookie, whoever asks", async () => {
    for (const cookie of ["", "__session=abc; NEXT_LOCALE=en", "NEXT_LOCALE=nonsense"]) {
      const { response, clerk: calls, tag } = await serve("/th/rooms/pool-villa", { cookie, "accept-language": "en" });
      expect([response.status, calls, tag]).toEqual([200, [], "villas"]);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    }
  });

  it("serves a staff shell without Clerk or a cookie, so two signed-in people get the same bytes", async () => {
    const bytes: string[] = [];
    for (const cookie of ["__session=first; __client_uat=1; NEXT_LOCALE=en", "__session=second; __client_uat=2; NEXT_LOCALE=th"]) {
      const { response, clerk: calls, tag } = await serve("/admin/today", { cookie, "accept-language": "th" });
      expect([response.status, calls, tag]).toEqual([200, [], "villas"]);
      expect(response.headers.has("set-cookie")).toBe(false);
      // The router's load times are the only difference between two renders.
      bytes.push((await response.text()).replace(/\bu:\d{13}/g, "u:0"));
    }
    expect(bytes[0]).toBe(bytes[1]);
  });

  it("keeps Clerk, the language cookie and private headers on every other request", async () => {
    const query = await serve("/th/rooms/pool-villa?checkin=2027-01-02", { "accept-language": "en" });
    expect([query.response.status, query.clerk, query.tag]).toEqual([200, ["/th/rooms/pool-villa"], null]);
    expect(query.response.headers.get("set-cookie")).toContain("NEXT_LOCALE=th");
    expect(query.response.headers.get("cache-control")).toBe(PRIVATE);
    const booking = await serve("/booking");
    expect([booking.response.status, booking.clerk, booking.tag]).toEqual([200, ["/booking"], null]);
    expect(booking.response.headers.get("cache-control")).toBe(PRIVATE);
  });

  it("still redirects by language itself when a request passes the edge rules, privately", async () => {
    const { response, tag } = await serve("/", { "accept-language": "th-TH,th;q=0.9" });
    expect([response.status, response.headers.get("location"), tag]).toEqual([307, site + "/th", null]);
    expect(response.headers.get("cache-control")).not.toContain("public");
  });
});

// Vercel's matching, from https://vercel.com/docs/build-output-api/configuration: in order, `src` on the
// path, every `has`, no `missing`; a rule without `continue` ends the search.
function edge(path: string, { cookie, language }: { cookie?: string; language?: string }) {
  const matches = ({ type, key, value }: NonNullable<EdgeRoute["has"]>[number]) => {
    const actual = type === "cookie" ? (key === "NEXT_LOCALE" ? cookie : undefined) : key === "accept-language" ? language : undefined;
    return actual !== undefined && new RegExp(value).test(actual);
  };
  const dropped: (string | { pre: string })[] = [];
  for (const route of sharedPageEdgeRoutes()) {
    const src = new RegExp(route.src).exec(path);
    if (!src || !(route.has ?? []).every(matches) || (route.missing ?? []).some(matches)) continue;
    if (route.status) return { status: route.status, location: route.headers!.Location!.replace("$1", src[1]!), dropped };
    dropped.push(...(route.transforms ?? []).map(({ target }) => target.key));
    expect(route.continue).toBe(true);
  }
  return { status: 200, location: null, dropped };
}

describe("edge rules", () => {
  // Accept-Language as browsers and common crawlers send it.
  const LANGUAGES = [
    undefined, "", "*", "en", "en-US,en;q=0.9", "en-GB,en-US;q=0.9,en;q=0.8,th;q=0.7", "th", "th-TH", "th-TH,th;q=0.9,en;q=0.8",
    "th,en-US;q=0.7,en;q=0.3", "zh-CN,zh;q=0.9", "zh-TW,zh;q=0.8,en-US;q=0.5", "zh-Hans-CN,zh-Hans;q=0.9", "zh-HK", "ja,en-US;q=0.9",
    "ja-JP", "ko-KR,ko;q=0.9", "fr-FR,fr;q=0.8,en-US;q=0.5", "fr-CH, fr;q=0.9, en;q=0.8, de;q=0.7, *;q=0.5", "de-AT,de;q=0.9", "es-419,es;q=0.9",
    "ru-RU,ru;q=0.9", "it-IT", "hi-IN,en-IN;q=0.9", "pt-BR,pt;q=0.9,en;q=0.8", "pt-BR,pt;q=0.9", "ca-ES,ca;q=0.9,es;q=0.8,en;q=0.7",
    "uk-UA,uk;q=0.9,ru;q=0.8", "nl-NL,nl;q=0.9,de;q=0.8", "sv,fi;q=0.5", "tha", "the-X,en", "fil-PH,en;q=0.5", "ita-IT", "de;q=1.0",
  ];

  it("sends every visitor where the server would", () => {
    for (const language of LANGUAGES) for (const cookie of [undefined, "", "nonsense", ...locales]) for (const page of PAGES) {
      const saved = cookie && isLocale(cookie) ? cookie : undefined;
      const locale = saved ?? requestLanguage(language ?? null) ?? defaultLocale;
      expect(edge(page, { cookie, language }).location, `${page} ${cookie} ${language}`)
        .toBe(locale === defaultLocale ? null : localizeHref(page, locale));
    }
  });

  it("leaves an address that already names its language, and every unlisted page, to the page itself", () => {
    for (const path of ["/th", "/th/services", "/zh-CN/rooms/pool-villa", "/en/services", "/booking", "/chat", "/admin", "/trip/s3cret", "/assets/a.js"]) {
      expect(edge(path, { cookie: "fr", language: "fr" }).location, path).toBeNull();
    }
  });

  it("drops only tracking parameters, only on listed pages", () => {
    const tracking = [{ pre: "utm_" }, "fbclid", "gclid", "gbraid", "wbraid", "msclkid", "ttclid", "mk", "invite"];
    for (const path of ["/", "/th", "/th/services", "/rooms/pool-villa"]) expect(edge(path, { cookie: "en" }).dropped, path).toEqual(tracking);
    for (const path of ["/booking", "/booking/pay", "/sign-in", "/admin/today", "/trip/s3cret"]) expect(edge(path, {}).dropped, path).toEqual([]);
  });

  it("answers a very long language header quickly", () => {
    const started = performance.now();
    edge("/", { language: `${"x".repeat(8_000)}${" ,".repeat(4_000)}` });
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe("clearing after a staff edit", () => {
  const context = Symbol.for("@vercel/request-context");
  afterEach(() => {
    vi.unstubAllEnvs();
    purge.mockReset();
    delete (globalThis as { [key: symbol]: unknown })[context];
  });

  it("confirms only what Vercel accepted", async () => {
    expect(await clearSharedPages("villas")).toEqual({ status: "local" });
    vi.stubEnv("VERCEL", "1");
    // Without a request context the SDK would do nothing and report success.
    expect(await clearSharedPages("villas")).toEqual({ status: "unconfirmed" });
    expect(purge).not.toHaveBeenCalled();
    (globalThis as { [key: symbol]: unknown })[context] = { get: () => ({ purge: {} }) };
    purge.mockRejectedValueOnce(new Error("429"));
    expect(await clearSharedPages("villas")).toEqual({ status: "unconfirmed" });
    purge.mockResolvedValueOnce();
    expect(await clearSharedPages("services")).toEqual({ status: "confirmed" });
    expect(purge).toHaveBeenLastCalledWith("services");
  });
});
