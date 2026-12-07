import { getRouter } from "../router";

// One router per server process, used only to match paths (never loaded or rendered).
let matcher: ReturnType<typeof getRouter> | undefined;

/**
 * The leaf route the router serves a request path with, as Start passes the path to request middleware
 * (normalized, still percent-encoded); undefined when no route matches and the root's not-found page
 * answers. Parsed and matched by the router itself, so the answer can never differ from the page served.
 */
export function matchedRouteId(pathname: string): string | undefined {
  matcher ??= getRouter();
  const location = matcher.parseLocation({ href: pathname, pathname, search: "", hash: "", state: { __TSR_index: 0 } });
  return matcher.getMatchedRoutes(location.pathname)[2]?.id;
}
