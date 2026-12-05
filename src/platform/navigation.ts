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

/** What a navigation would change: the page, and which search params. A hash-only change changes neither. */
export type LeaveAttempt = { pathChanges: boolean; changedSearch: string[] };
/** `blocks`: whether an attempt would lose work. `ask`: whether staff want to leave anyway. */
export type LeaveCheck = { blocks: (attempt: LeaveAttempt) => boolean; ask: () => Promise<boolean> };

// The mounted blocker's check, also run for navigations that leave the app (see `navigate`).
const leaveChecks = new Set<{ current: LeaveCheck }>();
const stayListeners = new Set<() => void>();
let asking = false;

/** Asks once. While the question is open, anything else that tries to leave stays where it is. */
async function askToLeave(check: LeaveCheck) {
  asking = true;
  try {
    const leave = await check.ask();
    if (!leave) for (const listener of stayListeners) listener();
    return leave;
  } finally {
    asking = false;
  }
}

/** Full URLs (`https:`, `mailto:`) load another document, so the router can't compare them with this page. */
const leavesDocument = (href: string) => /^[a-z][a-z\d+.-]*:/i.test(href.trim());

/** Asks before a navigation that leaves the app, then lets the router load it without the browser asking again. */
async function leaveDocument(router: AnyRouter, href: string, replace: boolean) {
  for (const { current: check } of leaveChecks) {
    if (asking) return;
    if (check.blocks({ pathChanges: true, changedSearch: [] }) && !(await askToLeave(check))) return;
  }
  void router.navigate({ href, replace, ignoreBlocker: true });
}

/** The search params whose values differ between two parsed search objects. */
function changedSearch(current: unknown, next: unknown) {
  const before = (current ?? {}) as Record<string, unknown>;
  const after = (next ?? {}) as Record<string, unknown>;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !deepEqual(before[key], after[key]));
}

/** TanStack numbers its history entries, so a Back that was undone can be repeated exactly. */
const historyIndex = (state: unknown) => (state as { __TSR_index?: number } | null)?.__TSR_index ?? 0;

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
      // TanStack hands the blocker this page as the destination of a full URL, so it would never ask.
      if (leavesDocument(href) && !options.ignoreBlocker) return void leaveDocument(router, href, replace);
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
 * While `enabled`, router navigations that `check.blocks` (links, push/replace, Back/Forward, full URLs)
 * wait for `check.ask`, one question at a time, and reload or closing the tab gets the browser's prompt.
 * TanStack's browser history keeps its own beforeunload listener for the page's lifetime; it only
 * prevents unloading while this is enabled.
 */
export function useNavigationBlocker(enabled: boolean, check: LeaveCheck) {
  const router = useTanstackRouter<AnyRouter>();
  const latest = useRef(check);
  useEffect(() => {
    latest.current = check;
  });
  useEffect(() => {
    if (!enabled) return;
    leaveChecks.add(latest);
    return () => {
      leaveChecks.delete(latest);
    };
  }, [enabled]);
  // A question left open by an unmounted host (its dialog went with it) must not hold later navigations.
  useEffect(
    () => () => {
      asking = false;
    },
    [],
  );
  const shouldBlockFn = useCallback(
    ({ action, current, next }: { action: string; current: { pathname: string; search: unknown }; next: { pathname: string; search: unknown } }) => {
      if (!latest.current.blocks({ pathChanges: current.pathname !== next.pathname, changedSearch: changedSearch(current.search, next.search) })) return false;
      if (asking) return true;
      if (action === "PUSH" || action === "REPLACE") return askToLeave(latest.current).then((leave) => !leave);
      // Back/Forward have already moved the browser. Blocking at once moves it back, so the address
      // and the page agree while staff decide, and a second Back stays put; Discard repeats the move.
      const target = historyIndex(window.history.state);
      void askToLeave(latest.current).then((leave) => {
        const steps = target - historyIndex(window.history.state);
        if (leave && steps) router.history.go(steps, { ignoreBlocker: true });
      });
      return true;
    },
    [router],
  );
  useBlocker({ shouldBlockFn, disabled: !enabled, enableBeforeUnload: enabled });
}

/** Runs `onStay` when staff answer Keep editing, so a page that wrote its URL ahead of the router can catch up. */
export function useNavigationStayed(onStay: () => void) {
  const latest = useRef(onStay);
  useEffect(() => {
    latest.current = onStay;
  });
  useEffect(() => {
    const listener = () => latest.current();
    stayListeners.add(listener);
    return () => {
      stayListeners.delete(listener);
    };
  }, []);
}
