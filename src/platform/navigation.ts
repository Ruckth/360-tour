import { useRouter as useTanstackRouter, useRouterState, useSearch, type AnyRouter, type RegisteredRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useMemo } from "react";
import { stringifyUrlSearch } from "./search";

/** A route path with each `$param` filled in. A splat route (`/admin/$`) would match any path, so it names none. */
type FilledPath<P extends string> =
  P extends `${infer Head}/$${infer Param}/${infer Rest}` ? Param extends "" ? never : `${Head}/${string}${FilledPath<`/${Rest}`>}`
  : P extends `${infer Head}/$${infer Param}` ? Param extends "" ? never : `${Head}/${string}`
  : P;
/** Registered route paths as links name them (an index route without its trailing slash), from the generated route tree. */
type AppPath = FilledPath<RegisteredRouter["routeTree"]["types"]["fileRouteTypes"]["to"]>;

/** The path of a registered route, optionally with a `?query`. Renaming a route breaks every such href at typecheck. */
export type AppHref = AppPath | `${AppPath}?${string}`;

/** `onlyWhileOn`: drop the navigation once the router has left that path or is on its way to another. */
type NavigationOptions = { scroll?: boolean; onlyWhileOn?: string };

/** `/admin/chats/` and `/admin/chats` are the same page. */
const withoutTrailingSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);
const samePage = (a: { pathname: string }, b: { pathname: string }) => withoutTrailingSlash(a.pathname) === withoutTrailingSlash(b.pathname);

/** The router's location: during a pending navigation, already the destination. Right for app chrome (the sidebar). */
export function usePathname() {
  return useRouterState({ select: (state) => state.location.pathname });
}

/** The router's search params: during a pending navigation, already the destination's. Pages use `usePageSearchParams`. */
export function useSearchParams() {
  const search = useRouterState({ select: (state) => state.location.searchStr });
  return useMemo(() => new URLSearchParams(search), [search]);
}

/**
 * The search params of the page this component renders in, read from its route match. They stay the
 * same while a navigation to another page is pending, so the page never reacts to the next page's URL.
 */
export function usePageSearchParams() {
  const search = useSearch({ strict: false, select: (params) => stringifyUrlSearch(params) });
  return useMemo(() => new URLSearchParams(search), [search]);
}

/**
 * True from the moment a navigation to another page (pathname) starts until that page renders. Updates
 * that change only the search params (filters, a chosen chat, typing in search) don't count.
 */
export function useNavigationPending() {
  return useRouterState({
    select: (state) => state.status === "pending" && state.resolvedLocation !== undefined &&
      !samePage(state.location, state.resolvedLocation),
  });
}

/** Calls `onRendered` once the router has rendered a navigation to another page (pathname); never on first load. */
export function usePageRendered(onRendered: () => void) {
  const router = useTanstackRouter<AnyRouter>();
  const rendered = useEffectEvent(onRendered);
  useEffect(() => router.subscribe("onRendered", ({ fromLocation, toLocation }) => {
    if (fromLocation && !samePage(fromLocation, toLocation)) rendered();
  }), [router]);
}

export function useSelectedLayoutSegment(parentPath: string) {
  const pathname = usePathname();
  const prefix = parentPath + "/";
  return pathname.startsWith(prefix) ? pathname.slice(prefix.length).split("/")[0] || null : null;
}

export function useRouter() {
  const router = useTanstackRouter<AnyRouter>();
  return useMemo(() => {
    // latestLocation already holds a navigation that has started but not rendered yet.
    const latestLocation = () => ({
      pathname: withoutTrailingSlash(router.latestLocation.pathname),
      search: router.latestLocation.searchStr.replace(/^\?/, ""),
    });

    function navigate(href: string, replace: boolean, options: NavigationOptions = {}) {
      if (options.onlyWhileOn !== undefined && latestLocation().pathname !== withoutTrailingSlash(options.onlyWhileOn)) return;
      void router.navigate({
        href,
        replace,
        resetScroll: options.scroll,
        hashScrollIntoView: options.scroll,
      });
    }

    return {
      push: (href: string, options?: NavigationOptions) => navigate(href, false, options),
      replace: (href: string, options?: NavigationOptions) => navigate(href, true, options),
      /** Where the router is, or is heading during a pending navigation. `search` has no leading "?". */
      latestLocation,
      prefetch(href: string) {
        const url = new URL(href, router.origin);
        if (url.origin !== router.origin) return;
        router.preloadRoute({ to: url.pathname, href: url.pathname + url.search + url.hash })
          .catch((error: unknown) => console.warn(`Could not preload ${href}`, error));
      },
    };
  }, [router]);
}
