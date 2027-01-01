import type { RegisteredRouter } from "@tanstack/react-router";
import type { Locale } from "@/i18n/routing";
import type { MouseEvent } from "react";

/**
 * A route path with each `$param` filled in. A splat route (`/admin/$`) would match any path, so it names
 * none. The optional `{-$locale}` segment is either left out (the default locale) or a real locale.
 * A `$param` is any string, so the type can't stop a value with an extra `/`; build such paths with a helper.
 */
type FilledPath<P extends string> =
  P extends `/{-$${string}}${infer Rest}` ? FilledPath<Rest extends "" ? "/" : Rest> | `/${Locale}${FilledPath<Rest>}`
  : P extends `${infer Head}/$${infer Param}/${infer Rest}` ? Param extends "" ? never : `${Head}/${string}${FilledPath<`/${Rest}`>}`
  : P extends `${infer Head}/$${infer Param}` ? Param extends "" ? never : `${Head}/${string}`
  : P;
/** Registered route paths as links name them (an index route without its trailing slash), from the generated route tree. */
type AppPath = FilledPath<Exclude<RegisteredRouter["routeTree"]["types"]["fileRouteTypes"]["to"], UnlinkedPath>>;
/**
 * Secret-link pages nothing in the app links to: their address is made as text and handed to a customer.
 * Leaving them out keeps the union of paths within what TypeScript can represent.
 */
type UnlinkedPath = "/{-$locale}/results/$token";

/** The path of a registered route, optionally with a `?query` or `#fragment`. Renaming a route breaks every such href at typecheck. */
export type AppHref = AppPath | `${AppPath}?${string}` | `${AppPath}#${string}`;
/** A link out of the app (another site, mail, phone) or to a fragment of this page. */
type ExternalHref = `https://${string}` | `http://${string}` | `mailto:${string}` | `tel:${string}` | `#${string}`;
/** What `Link` and `push`/`replace` accept. Build dynamic paths with a typed helper; see `unsafeHref` for stored URLs. */
export type Href = AppHref | ExternalHref;

/**
 * For a URL the type system can't see: one read from data or from the address bar (a validated
 * `returnTo`, the page's own address). The caller vouches that it is an app path or a full URL. Never
 * use it for a path built in code: write a typed builder that returns `AppHref` instead.
 */
export function unsafeHref(url: string): Href {
  return url as Href;
}

/** `href` with `search` added to its query (before any `#fragment`), when there is any. */
export function withSearch(href: AppHref, search: URLSearchParams | string): AppHref {
  const query = search.toString();
  if (!query) return href;
  const hashAt = href.indexOf("#");
  const [base, hash] = hashAt === -1 ? [href, ""] : [href.slice(0, hashAt), href.slice(hashAt)];
  // More search params keep an app href an app href.
  return `${base}${base.includes("?") ? "&" : "?"}${query}${hash}` as AppHref;
}

/**
 * For a link that opens its record where the list is (469): a plain click calls `open` without a page load, while Cmd, Ctrl,
 * Shift or a middle click stay the browser's, so the record can be opened in a new tab.
 */
export function opensInPlace(open: (link: HTMLAnchorElement) => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(event.currentTarget);
  };
}
