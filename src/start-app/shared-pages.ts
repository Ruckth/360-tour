import { defaultLocale, locales, type Locale } from "../i18n/routing";

/**
 * Public pages every visitor sees the same way, and the empty staff shell, kept on Vercel's CDN so a visit
 * never waits for a server to start. Nothing is shared by default. A loader marks its answer (SHARED_ANSWER_HEADER) once every read
 * behind it succeeded, and `sharedResponses` (server.ts, around the whole server entry) turns the mark into
 * caching headers only for a plain 200 to a listed page, or to a server function a listed page calls.
 * Everything else keeps `private, no-store`.
 *
 * Pure and import-free besides the locale list: the build config generates the edge rules from it.
 */

/** Internal mark from a loader to `sharedResponses`; never sent to a visitor. */
export const SHARED_ANSWER_HEADER = "x-shared-answer";
/** Internal mark that keeps an answer private whatever else marked it; never sent to a visitor. */
export const SHARED_HELD_HEADER = "x-shared-answer-held";

/**
 * What an answer was built from. `static`: only text shipped with the build. `villas` and `services` are
 * cleared when staff edit one (villa-invalidation.server.ts). Every guest page shows the resort's contacts
 * too, so a change to them in Settings clears all four.
 */
export type SharedContent = "static" | "villas" | "services" | "settings";
const SHARED_CONTENT: readonly string[] = ["static", "villas", "services", "settings"] satisfies SharedContent[];

const translated = locales.filter((locale) => locale !== defaultLocale);
const PAGE = "/(?:services|experiences|terms|privacy|trip|rooms/[a-z0-9-]+)";
const SHARED_PATH = `^(?:/(?:${translated.join("|")}))?(?:/|${PAGE})?$`;
const sharedPath = new RegExp(SHARED_PATH);

/**
 * A staff page's server HTML holds no one's data: Clerk's server check is skipped for it (start.ts), so it
 * is the same empty shell for everybody, and the browser finds the session. A redirect or a missing page is
 * not a 200, so it is never stored.
 */
const sharedShell = /^\/admin(?:\/[^/]+)*$/;

/** Whether a path belongs to a listed page, in any language. */
export const sharedPathname = (pathname: string) => sharedPath.test(pathname);

/** A listed page or staff shell without a query. A query can change the page, or carry something personal. */
export function isSharedPageRequest(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const url = URL.parse(request.url);
  return url !== null && url.search === "" && (sharedPathname(url.pathname) || sharedShell.test(url.pathname));
}

/** The browser's own call to a server function; any other caller gets a different answer format. */
const isSharedDataRequest = (request: Request) =>
  request.method === "GET" && request.headers.get("x-tsr-serverfn") === "true" &&
  URL.parse(request.url)?.pathname.startsWith("/_serverFn/") === true;

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FRESH_SECONDS = MINUTE;

/**
 * How long an old copy may still answer while a new one is made behind it. A new deployment starts with an
 * empty cache, so text can stay long. Data stays a day only where staff edits can clear it; otherwise the
 * same hour the villa cache already allows (villa-runtime-cache.ts).
 */
function staleSeconds(content: string, clearable: boolean) {
  if (content === "static") return 7 * DAY;
  return clearable && content !== "settings" ? DAY : HOUR;
}

export type SharedOptions = {
  /** Whether this deployment accepts the clearing call after a staff edit. */
  clearable: () => boolean;
};

function sharedHeaders(content: string, clearable: boolean): Record<string, string> {
  return {
    // Browsers ask again every time; only the CDN keeps a copy. Vercel strips its own header.
    "cache-control": "public, max-age=0, must-revalidate",
    "vercel-cdn-cache-control": `max-age=${FRESH_SECONDS}, stale-while-revalidate=${staleSeconds(content, clearable)}`,
    "vercel-cache-tag": content,
  };
}

const TRACE_TAGS = /<meta name="(?:sentry-trace|baggage)" content="[^"]*"\/>/g;

type Fetch<A extends unknown[]> = (request: Request, ...rest: A) => Response | Promise<Response>;

/** Wraps the whole server entry, so it judges the final answer: its status and any cookie set on the way. */
export function sharedResponses<A extends unknown[]>(entry: { fetch: Fetch<A> }, options: SharedOptions): { fetch: Fetch<A> } {
  return {
    async fetch(request, ...rest) {
      const response = await entry.fetch(request, ...rest);
      const content = response.headers.get(SHARED_ANSWER_HEADER);
      const held = response.headers.has(SHARED_HELD_HEADER);
      if (content === null && !held) return response;
      const headers = new Headers(response.headers);
      headers.delete(SHARED_ANSWER_HEADER);
      headers.delete(SHARED_HELD_HEADER);
      const shared = !held && content !== null && response.status === 200 && SHARED_CONTENT.includes(content) &&
        !headers.has("set-cookie") && !request.headers.has("authorization") &&
        (isSharedPageRequest(request) || isSharedDataRequest(request));
      let body: BodyInit | null = response.body;
      if (shared) {
        // With error reporting on, each answer names its own trace (Sentry). A stored shell names none.
        if (sharedShell.test(URL.parse(request.url)!.pathname)) {
          body = (await response.text()).replace(TRACE_TAGS, "");
          headers.delete("content-length");
        }
        // Clerk notes each caller's sign-in state on server-function answers.
        for (const name of [...headers.keys()]) if (name.startsWith("x-clerk-")) headers.delete(name);
        for (const [name, value] of Object.entries(sharedHeaders(content, options.clearable()))) headers.set(name, value);
      }
      return new Response(body, { status: response.status, statusText: response.statusText, headers });
    },
  };
}

// ---------------------------------------------------------------- edge rules (vite.start.config.ts)

type RouteCondition = { type: "cookie" | "header"; key: string; value: string };
export type EdgeRoute = {
  src: string;
  caseSensitive?: true;
  has?: RouteCondition[];
  missing?: RouteCondition[];
  status?: number;
  headers?: Record<string, string>;
  transforms?: { type: "request.query"; op: "delete"; target: { key: string | { pre: string } } }[];
  continue?: true;
};

/** Ad and mail tools add these to every link. No server code reads them; the browser still sees them. */
const TRACKING_PARAMS: readonly (string | { pre: string })[] = [
  { pre: "utm_" }, "fbclid", "gclid", "gbraid", "wbraid", "msclkid", "ttclid", "mk", "invite",
];

const languageOf = (locale: Locale) => locale.split("-")[0]!;
const languages = locales.map(languageOf).join("|");
/** The whole Accept-Language header when its first language the site speaks is this one. */
const prefers = (locale: Locale) =>
  `^(?:(?!\\s*(?:${languages})(?:[-;,\\s]|$))[^,]*,)*\\s*${languageOf(locale)}(?:[-;,\\s].*)?$`;

/**
 * A cached page is served without running site-redirect.server.ts, so Vercel itself must send a visitor to
 * their language first: the saved choice, else the first supported browser language, as `siteRedirect` does.
 * Then the tracking parameters go, so every ad link shares one copy of the page.
 */
export function sharedPageEdgeRoutes(): EdgeRoute[] {
  // The empty group for the home page keeps `$1` valid: "/" → "/th", "/services" → "/th/services".
  const page = `^(${PAGE}|)/?$`;
  const redirect = (locale: Locale): Pick<EdgeRoute, "status" | "headers"> => ({
    status: 307, headers: { Location: `/${locale}$1`, "Cache-Control": "private, no-store, max-age=0" },
  });
  const cookie = (value: string): RouteCondition => ({ type: "cookie", key: "NEXT_LOCALE", value: `^(?:${value})$` });
  return [
    ...translated.map((locale): EdgeRoute => ({ src: page, caseSensitive: true, has: [cookie(locale)], ...redirect(locale) })),
    ...translated.map((locale): EdgeRoute => ({
      src: page, caseSensitive: true, missing: [cookie(locales.join("|"))],
      has: [{ type: "header", key: "accept-language", value: prefers(locale) }], ...redirect(locale),
    })),
    {
      src: SHARED_PATH, caseSensitive: true, continue: true,
      transforms: TRACKING_PARAMS.map((key) => ({ type: "request.query", op: "delete", target: { key } })),
    },
  ];
}
