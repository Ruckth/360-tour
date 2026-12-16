/** Prefixes that live outside the locale routes, so the locale middleware must not localize them. */
const EXEMPT_PREFIXES = ["/api", "/admin", "/__clerk", "/sign-in", "/sign-up"];

/** The customer display and the partner portal are their own routes with their own messages. */
const EXEMPT_ROUTES = ["/display", "/service-fulfillment", "/partners"];

export function bypassesI18n(pathname: string): boolean {
  return (
    EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix)) ||
    EXEMPT_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`))
  );
}
