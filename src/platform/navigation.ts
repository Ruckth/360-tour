import { deepEqual, useBlocker, useRouter as useTanstackRouter, useRouterState, useSearch, type AnyRouter, type RegisteredRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef } from "react";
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

/**
 * `onlyWhileOn`: drop the navigation once the router has left that path or is on its way to another.
 * `ignoreBlocker`: skip the unsaved-changes prompt, for a URL change made after saving or after the
 * editor already asked (see `useUnsavedGuard`).
 */
type NavigationOptions = { scroll?: boolean; onlyWhileOn?: string; ignoreBlocker?: boolean };

/** What a blocked navigation would change. A hash-only change changes neither. */
export type LeaveAttempt = { pathChanges: boolean; searchChanges: boolean };

/** `/admin/chats/` and `/admin/chats` are the same page. */
const withoutTrailingSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

/** Maps a pathname to the page it shows, e.g. an alias (`/admin`) to the page it redirects to. */
type PagePath = (pathname: string) => string;
type Located = { pathname: string };
const pageOf = (location: Located, pagePath?: PagePath) => {
  const pathname = withoutTrailingSlash(location.pathname);
  return pagePath ? pagePath(pathname) : pathname;
};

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

/** The pathname of the page on screen: during a pending navigation, still the current page's. */
export function usePagePathname() {
  return useRouterState({ select: (state) => withoutTrailingSlash(state.matches.at(-1)?.pathname ?? state.location.pathname) });
}

/**
 * True from the moment a navigation to another page (pathname) starts until that page renders. Updates
 * that change only the search params (filters, a chosen chat, typing in search) don't count, nor does
 * an alias that `pagePath` maps to the page already on screen.
 */
export function useNavigationPending(pagePath?: PagePath) {
  return useRouterState({
    select: (state) => state.status === "pending" && state.resolvedLocation !== undefined &&
      pageOf(state.location, pagePath) !== pageOf(state.resolvedLocation, pagePath),
  });
}

type PageChangeHandlers = {
  /** A navigation starts, before anything renders. */
  onStart: () => void;
  /** It has rendered another page (pathname). */
  onRendered: () => void;
  /** It ended on the page already on screen: only the search changed, Back returned here, or it was dropped. */
  onSettled: () => void;
  pagePath?: PagePath;
};

/** Follows navigations (never the first load) from start to the page they end on. */
export function usePageChange({ onStart, onRendered, onSettled, pagePath }: PageChangeHandlers) {
  const router = useTanstackRouter<AnyRouter>();
  const changesPage = useEffectEvent(({ fromLocation, toLocation }: { fromLocation?: Located; toLocation: Located }) =>
    fromLocation !== undefined && pageOf(fromLocation, pagePath) !== pageOf(toLocation, pagePath));
  const started = useEffectEvent(onStart);
  const rendered = useEffectEvent(onRendered);
  const settled = useEffectEvent(onSettled);
  useEffect(() => {
    // Both carry the page on screen as `fromLocation`, so a dropped navigation settles from and to that page.
    const stopStart = router.subscribe("onBeforeNavigate", (event) => {
      if (event.fromLocation !== undefined) started();
    });
    const stopRendered = router.subscribe("onRendered", (event) => {
      if (changesPage(event)) rendered();
    });
    const stopResolved = router.subscribe("onResolved", (event) => {
      if (event.fromLocation !== undefined && !changesPage(event)) settled();
    });
    return () => {
      stopStart();
      stopRendered();
      stopResolved();
    };
  }, [router]);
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
        ignoreBlocker: options.ignoreBlocker,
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

/**
 * While `enabled`, every router navigation (links, push/replace, Back/Forward) waits for
 * `shouldBlock`, and reload or closing the tab gets the browser's prompt. While disabled no blocker
 * is registered, so nothing waits and the browser never asks.
 */
export function useNavigationBlocker(enabled: boolean, shouldBlock: (attempt: LeaveAttempt) => Promise<boolean>) {
  const latest = useRef(shouldBlock);
  useEffect(() => {
    latest.current = shouldBlock;
  });
  const shouldBlockFn = useCallback(
    ({ current, next }: { current: { pathname: string; search: unknown }; next: { pathname: string; search: unknown } }) =>
      latest.current({ pathChanges: current.pathname !== next.pathname, searchChanges: !deepEqual(current.search, next.search) }),
    [],
  );
  useBlocker({ shouldBlockFn, disabled: !enabled, enableBeforeUnload: enabled });
}
