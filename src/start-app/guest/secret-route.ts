import { decodeEscapes, isSecretPath, SECRET_QUERY_KEYS, secretRouteTemplate } from "convex/shared/secretLinks";

/**
 * Secret-link pages (shop plan W13a-1, contract C); the classification itself is shared with Convex in
 * convex/shared/secretLinks.ts. Every answer for such a page is private, hidden from search and sends no
 * referrer (privateResponses, around the whole server entry, and nitro-errors.ts for the errors Nitro
 * answers before Start). Navigation reaches them only by loading a new document (platform/navigation).
 * Analytics, first-party capture, chat records and error reports keep only the route template.
 * Browser-safe and pure.
 */

export {
  isSecretPath, redactSecretPath, SECRET_PATH_PREFIXES, secretRouteTemplate,
} from "convex/shared/secretLinks";

/** On every answer for a secret page, including redirects, errors and 404s. */
export const SECRET_ROUTE_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "private, no-store, max-age=0",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow, noarchive",
};

export function secretRoutePolicy(pathname: string): {
  kind: "public" | "secret";
  routeTemplate: string | null;
  headers: Record<string, string>;
} {
  const routeTemplate = secretRouteTemplate(pathname);
  return routeTemplate
    ? { kind: "secret", routeTemplate, headers: { ...SECRET_ROUTE_HEADERS } }
    : { kind: "public", routeTemplate: null, headers: {} };
}

/**
 * The anonymous guest routes that serve secret links, by route ID. Only a request the router matches to
 * one of these leaves skips Clerk's server check (start.ts). Each new secret-link route adds its ID here;
 * until it does, its pages answer 404 (see secretLinkRequest).
 */
export const ANONYMOUS_SECRET_ROUTES: readonly string[] = ["/{-$locale}/booking/pay", "/{-$locale}/booking/success", "/{-$locale}/pay/$token", "/{-$locale}/trip/$token", "/{-$locale}/receipt/$token", "/{-$locale}/results/$token", "/partners/join/$token"];

/**
 * What the server does with a page request before Clerk sees it. Clerk's handshake redirect carries the
 * whole request URL to Clerk, so no URL holding a secret may reach it.
 * - `skip-clerk`: the router serves it with an anonymous secret-link route, or with only its not-found
 *   page (a secret-looking address no route answers).
 * - `not-found`: a secret-looking address some other route would answer (a protected screen, or a
 *   page under a mistyped locale): a bare private 404, with neither Clerk nor that route.
 * - `strip`: an ordinary page whose query points at a secret page (an older chat link's `returnTo`):
 *   load it again without those parameters, sending no referrer.
 * - `clerk`: everything else, protected screens included.
 * `routeId` is the leaf route the router matches the path to, undefined when none does.
 */
export function secretLinkRequest(pathname: string, search: string, routeId: string | undefined):
  { action: "skip-clerk" | "not-found" | "clerk" } | { action: "strip"; location: string } {
  if (routeId && ANONYMOUS_SECRET_ROUTES.includes(routeId)) return { action: "skip-clerk" };
  if (isSecretPath(pathname)) return { action: routeId ? "not-found" : "skip-clerk" };
  const params = [...new URLSearchParams(search)];
  const kept = params.filter(([, value]) => !pointsAtSecret(value));
  if (kept.length === params.length) return { action: "clerk" };
  const query = new URLSearchParams(kept).toString();
  return { action: "strip", location: `${pathname}${query ? `?${query}` : ""}` };
}

export function withHeaders(response: Response, headers: Readonly<Record<string, string>>) {
  try {
    for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
    return response;
  } catch {
    // Immutable headers (Response.redirect, a fetched answer): copy it.
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(headers)) copy.headers.set(name, value);
    return copy;
  }
}

type Fetch<A extends unknown[]> = (request: Request, ...rest: A) => Response | Promise<Response>;

/**
 * Wraps the whole server entry, so the private headers are on the final answer for a secret path,
 * whatever produced it: Start's own early redirects and 400s, middleware and route redirects, 404s,
 * HEAD and errors. A thrown error becomes a bare 500.
 */
export function privateResponses<A extends unknown[]>(entry: { fetch: Fetch<A> }): { fetch: Fetch<A> } {
  return {
    async fetch(request, ...rest) {
      let pathname: string | null = null;
      try {
        pathname = new URL(request.url).pathname;
      } catch {
        // Start answers an unparseable URL itself.
      }
      const { kind, headers } = secretRoutePolicy(pathname ?? "/");
      if (kind !== "secret") return entry.fetch(request, ...rest);
      let response: Response;
      try {
        response = await entry.fetch(request, ...rest);
      } catch {
        response = new Response(null, { status: 500, statusText: "Internal Server Error" });
      }
      return withHeaders(response, headers);
    },
  };
}

// ---------------------------------------------------------------- free text (error reports)

const SECRET_KEYS = new Set<string>(SECRET_QUERY_KEYS);
// A URL, a schemeless host+path (`resort.example/trip/…`), or a path starting at a slash that does not
// follow a word, dot, slash, backslash or percent (still matching `url:/trip/…` after a colon).
const URL_CANDIDATE = /https?:\/\/[^\s"'<>`()]+|(?<![\w./\\@-])(?:(?:[a-z0-9-]+\.)+[a-z]{2,}|localhost)(?::\d+)?\/[^\s"'<>`()]*|(?<![\w./\\%])\/[^\s"'<>`()]*/gi;
const PARAM = /([?#&;])([^=&#;]*)=([^&#;]*)/g;
// A secret parameter outside any URL (`#pair=…` on its own, `token=…` in a message).
const LOOSE_PARAM = new RegExp(`(^|[\\s?#&;,(])(${SECRET_QUERY_KEYS.join("|")})=[^&#;\\s"'<>,)]*`, "gi");
const BASE = "http://redact.invalid";

function decoded(value: string) {
  return decodeEscapes(value.replace(/\+/g, " "));
}

function isHashSecretPath(body: string): boolean {
  return (body.startsWith("/") || /^[^=?&#]+\//.test(body)) && isSecretPath(body);
}

function pointsAtSecret(value: string) {
  const text = decoded(value).trim();
  let target: string | null = null;
  if (text.startsWith("/") || /^https?:\/\//i.test(text)) {
    target = text;
  } else {
    const schemeless = /^(?:(?:[a-z0-9-]+\.)+[a-z]{2,}|localhost)(?::\d+)?(\/.*)$/i.exec(text);
    if (schemeless) target = schemeless[1]!;
  }
  if (!target) return false;
  try {
    const url = new URL(target, BASE);
    return isSecretPath(url.pathname) || (url.hash.length > 1 && isHashSecretPath(url.hash.slice(1)));
  } catch {
    return false;
  }
}

function redactParam(whole: string, separator: string, key: string, value: string) {
  return SECRET_KEYS.has(decoded(key).toLowerCase()) || pointsAtSecret(value) ? `${separator}${key}=[redacted]` : whole;
}

function redactFragment(hash: string): string {
  if (!hash) return "";
  const body = hash.slice(1);
  if (/^https?:\/\//i.test(body)) return `#${redactCandidate(body)}`;
  if (body.startsWith("/") || /^[^=?&#]+\//.test(body)) {
    const template = secretRouteTemplate(body);
    if (template) return `#${template}`;
  }
  return hash.replace(PARAM, redactParam);
}

function redactTail(tail: string): string {
  if (!tail) return "";
  const hashIndex = tail.indexOf("#");
  const query = hashIndex < 0 ? tail : tail.slice(0, hashIndex);
  const hash = hashIndex < 0 ? "" : tail.slice(hashIndex);
  return query.replace(PARAM, redactParam) + redactFragment(hash);
}

function redactCandidate(candidate: string) {
  const split = candidate.search(/[?#]/);
  const head = split < 0 ? candidate : candidate.slice(0, split);
  const tail = split < 0 ? "" : candidate.slice(split);
  const absolute = /^https?:\/\//i.test(head);
  let pathname = head;
  let origin = "";
  if (absolute) {
    try {
      const url = new URL(head);
      origin = url.origin;
      pathname = url.pathname;
    } catch {
      // Malformed host/port (e.g. `:99999`): split authority from path so secret segments still redact.
      const slash = head.indexOf("/", head.indexOf("://") + 3);
      origin = slash < 0 ? head : head.slice(0, slash);
      pathname = slash < 0 ? "/" : head.slice(slash);
    }
  } else if (!head.startsWith("/")) {
    const slash = head.indexOf("/");
    origin = slash < 0 ? head : head.slice(0, slash);
    pathname = slash < 0 ? "/" : head.slice(slash);
  }
  const routeTemplate = secretRouteTemplate(pathname);
  // A secret page keeps only its template: no query, no fragment.
  if (routeTemplate) return `${origin}${routeTemplate}`;
  return head + redactTail(tail);
}

/** For free text that may hold URLs (error reports): every URL or path in it, with its secrets removed. */
export function redactSecretText(text: string): string {
  return text.replace(URL_CANDIDATE, redactCandidate).replace(LOOSE_PARAM, "$1$2=[redacted]");
}
