import { createBrowserHistory, deepEqual, useBlocker, useRouter as useTanstackRouter, useRouterState, useSearch, type AnyRouter, type HistoryLocation, type RegisteredRouter } from "@tanstack/react-router";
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
 * Every write from an effect, or from a timer or promise an effect started, passes the page's own path
 * (the `navigation/no-effect-url-writes` lint rule): the page is still on screen while the next one
 * loads, and its write would abort that navigation.
 * `ignoreBlocker`: skip the unsaved-changes prompt, for a URL change made after saving or after the
 * editor already asked (see `useUnsavedGuard`).
 */
type NavigationOptions = { scroll?: boolean; onlyWhileOn?: string; ignoreBlocker?: boolean };

/** What a navigation would change: the page, and which search params. A hash-only change changes neither. */
export type LeaveAttempt = { pathChanges: boolean; changedSearch: string[] };
/**
 * `blocks`: whether an attempt would lose work. `ask`: whether staff want to leave anyway; when
 * `signal` aborts, the question no longer applies and closes as Keep editing.
 */
export type LeaveCheck = { blocks: (attempt: LeaveAttempt) => boolean; ask: (signal: AbortSignal) => Promise<boolean> };

// The mounted blocker's check, also run for navigations that leave the app (see `navigate`).
const leaveChecks = new Set<{ current: LeaveCheck }>();
const stayListeners = new Set<() => void>();
/**
 * The open question, and for Back/Forward the entry Discard goes to. There is one at a time:
 * anything else that tries to leave meanwhile stays put.
 */
let question: { asked: AbortController; destination?: Entry } | null = null;

/** Asks once. Leaving needs Discard, given while the question still applied. */
async function askToLeave(check: LeaveCheck, destination?: Entry) {
  const asked = { asked: new AbortController(), destination };
  question = asked;
  try {
    const leave = (await check.ask(asked.asked.signal)) && !asked.asked.signal.aborted;
    if (!leave) {
      for (const listener of stayListeners) listener();
      // A Back/Forward pressed while the dialog was open can arrive after it closed. It is held too.
      if (guarded) holdOn(entryOf(window.history.state));
    }
    return leave;
  } finally {
    if (question === asked) question = null;
  }
}

/** Closes the open question as Keep editing: the page it asked about has changed since. */
function cancelQuestion() {
  question?.asked.abort();
  question = null;
}

/** A full URL (`https:`, `mailto:`), which the router loads as another document; null for app paths. */
function fullUrl(href: string) {
  if (!/^[a-z][a-z\d+.-]*:/i.test(href.trim())) return null;
  try {
    return new URL(href.trim());
  } catch {
    return null;
  }
}

/** Asks before a navigation that leaves the app, then lets the router load it without the browser asking again. */
async function leaveDocument(router: AnyRouter, href: string, replace: boolean) {
  for (const { current: check } of leaveChecks) {
    if (question) return;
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

/** TanStack's id and number for a history entry, kept in its `history.state`. */
function entryOf(state: unknown) {
  const tanstack = state as { __TSR_key?: string; key?: string; __TSR_index?: number } | null;
  return { key: tanstack?.__TSR_key ?? tanstack?.key, index: tanstack?.__TSR_index ?? 0 };
}
type Entry = ReturnType<typeof entryOf>;

/**
 * How long Back/Forward must pause before a held one is undone. Browsers queue history moves, so
 * a move made while another press is on its way lands on the wrong entry.
 */
const SETTLE_MS = 60;

/**
 * A held Back/Forward: from the move the guard kept from the router until the browser is back on the
 * page's entry, or until Discard's move lands. Meanwhile every move belongs to it and never reaches
 * the router, and URL writes wait: they would land on whichever entry the browser is on. Nothing else
 * ends it: the work being saved or the question closing still lets the browser get back.
 */
type Hold = {
  /** The page's entry, which the router never left. */
  home: Entry;
  /** URL writes (pushState/replaceState), made in order once the browser is back on `home`. */
  writes: (() => void)[];
  timer?: ReturnType<typeof setTimeout>;
  /** The guard's move back to `home` is on its way. */
  restoring: boolean;
  /** Discard: where to go instead. `moving` once that move is on its way. */
  leaving?: Entry;
  moving: boolean;
};
let hold: Hold | null = null;
// Whether the app's history is the guarded one, which holds Back/Forward (see `createGuardedHistory`).
let guarded = false;
// The mounted blocker's check for a Back/Forward that isn't held yet.
let popGuard: ((event: PopStateEvent) => void) | null = null;

/** Holds from `home` (unless already held), and waits for presses to pause. */
function holdOn(home: Entry) {
  const held = (hold ??= { home, writes: [], restoring: false, moving: false });
  clearTimeout(held.timer);
  held.timer = setTimeout(settle, SETTLE_MS);
}

/** Once presses pause: moves the browser back to the page's entry, unless it is there already. */
function settle() {
  const held = hold;
  if (!held || held.leaving) return;
  const here = entryOf(window.history.state);
  if (here.key === held.home.key) backHome(held);
  else if (held.restoring) holdOn(held.home);
  else {
    held.restoring = true;
    window.history.go(held.home.index - here.index);
  }
}

/** The browser is on the page's entry again: the hold ends, and the waiting writes are made there. */
function backHome(held: Hold) {
  clearTimeout(held.timer);
  hold = null;
  for (const write of held.writes) write();
}

/** Discard on a held Back/Forward: one move to `destination`, after the guard's own move back has landed. */
function leaveTo(destination: Entry) {
  const held = (hold ??= { home: entryOf(window.history.state), writes: [], restoring: false, moving: false });
  clearTimeout(held.timer);
  held.leaving = destination;
  if (!held.restoring) move(held, destination);
}

function move(held: Hold, destination: Entry) {
  const here = entryOf(window.history.state);
  held.moving = true;
  if (here.key !== destination.key) window.history.go(destination.index - here.index);
  // Already there (Discard before the move back): the router follows the browser.
  else window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
}

function onPopState(event: PopStateEvent) {
  const held = hold;
  if (!held) return popGuard?.(event);
  // Discard's move has landed, and the router follows it. The page's waiting writes are dropped:
  // the router has them, and the page they describe is being left.
  if (held.moving) {
    hold = null;
    return;
  }
  event.stopImmediatePropagation();
  held.restoring = false;
  if (held.leaving) move(held, held.leaving);
  else if (entryOf(window.history.state).key === held.home.key) backHome(held);
  else holdOn(held.home);
}

/**
 * The app's browser history (`getRouter`), with the leave guard's popstate listener ahead of
 * TanStack's. Browsers run a window's listeners in the order they were added, capture or not, and a
 * held Back/Forward must never reach the router. URL writes wait while one is held (see `Hold`).
 * On the server, undefined: the router's own history.
 */
export function createGuardedHistory() {
  if (typeof window === "undefined") return undefined;
  if (!guarded) window.addEventListener("popstate", onPopState, { capture: true });
  guarded = true;
  const history = createBrowserHistory();
  for (const method of ["pushState", "replaceState"] as const) {
    // TanStack's own, which tells the router about writes made by other code.
    const write = window.history[method];
    window.history[method] = (data: unknown, unused: string, url?: string | URL | null) => {
      if (!hold) return write.call(window.history, data, unused, url);
      // TanStack's own write has told the router already, so it stays quiet when it is made.
      const quiet = history._ignoreSubscribers;
      hold.writes.push(() => {
        history._ignoreSubscribers = quiet;
        write.call(window.history, data, unused, url);
        history._ignoreSubscribers = false;
      });
    };
  }
  const destroy = history.destroy;
  history.destroy = () => {
    clearTimeout(hold?.timer);
    hold = null;
    destroy();
  };
  return history;
}

/** `/admin/chats/` and `/admin/chats` are the same page. */
const withoutTrailingSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

/** Maps a pathname to the page it shows, e.g. an alias (`/admin`) to the page it redirects to. */
type PagePath = (pathname: string) => string;
type Located = { pathname: string };
const pageOf = (location: Located, pagePath?: PagePath) => {
  const pathname = withoutTrailingSlash(location.pathname);
  return pagePath ? pagePath(pathname) : pathname;
};

/*
 * Two views of the URL. TanStack moves its location to the destination as soon as a navigation starts,
 * while the page on screen stays mounted (and keeps running effects) until the next page renders:
 *
 * - Pending (`usePathname`, `useSearchParams`, `router.latestLocation()`): where the router is or is
 *   heading. Right for app chrome that should follow a click at once (the sidebar highlight), and for
 *   inputs driven straight by the URL, which must see the page's own write in the same render.
 * - Committed (`usePagePathname`, `usePageSearchParams`): the page on screen, from its route match. Right
 *   for what a page renders and acts on, so it never shows or reacts to the next page's URL (a filter
 *   emptying, a tab switching back to its default). It follows the page's own URL writes once they commit,
 *   a moment after the write: an input bound to it keeps what was typed in local state until then.
 */

/**
 * The router's location: during a pending navigation, already the destination's path. For app chrome
 * (the sidebar); a page reads `usePagePathname`.
 */
export function usePathname() {
  return useRouterState({ select: (state) => state.location.pathname });
}

/**
 * The router's search params: during a pending navigation, already the destination's. For chrome, and for
 * a page input bound straight to the URL. Anything else a page shows or decides from its URL reads
 * `usePageSearchParams`, or it flashes the next page's values while that page loads.
 */
export function useSearchParams() {
  const search = useRouterState({ select: (state) => state.location.searchStr });
  return useMemo(() => new URLSearchParams(search), [search]);
}

/**
 * The search params of the page this component renders in, read from its route match. They stay the
 * same while a navigation to another page is pending, so the page never reacts to the next page's URL.
 * After the page's own `push`/`replace` they change once that navigation commits, not in the same render.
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
 * The history entry the router has settled on (TanStack's key), or null while a navigation or a search
 * update loads. It changes with every navigation that commits, the page's own replace included, and a Back
 * to an entry whose URL looks the same. For work that waits until staff's navigation is over, and for an
 * input that tells its own URL writes landing from someone else's.
 */
export function useSettledEntry() {
  return useRouterState({ select: (state) => (state.status === "idle" ? state.resolvedLocation?.state.__TSR_key ?? "" : null) });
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
      const url = fullUrl(href);
      if (url && !options.ignoreBlocker) {
        const page = router.history.location;
        // mailto:, tel: and other handlers open another app and leave this page as it is.
        if (url.protocol !== "http:" && url.protocol !== "https:") options = { ...options, ignoreBlocker: true };
        // Only the hash differs: this page stays, so the usual comparison applies (it never asks).
        else if (url.origin === window.location.origin && url.pathname === page.pathname && url.search === page.search) href = url.pathname + url.search + url.hash;
        // Another document. TanStack hands the blocker this page as its destination, so ask here.
        else return void leaveDocument(router, href, replace);
      }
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
 * A push or replace made while the question is open closes it as Keep editing when it changes what the
 * question is about: another page, a search param the check guards, or the entry Forward would reach.
 *
 * Back/Forward have already moved the browser when they are heard. With the guarded history this
 * blocker hears them first and holds them (see `Hold`): the router never sees them, so the page stays,
 * and the browser goes back to the page's entry (by TanStack's key) once presses pause. Discard goes to
 * the entry the first press reached, and only that move reaches the router.
 *
 * TanStack's browser history keeps its own beforeunload listener for the page's lifetime; it only
 * prevents unloading while this is enabled.
 */
export function useNavigationBlocker(enabled: boolean, check: LeaveCheck) {
  const router = useTanstackRouter<AnyRouter>();
  const latest = useRef(check);
  useEffect(() => {
    latest.current = check;
  });
  const attempt = useCallback(
    (from: { pathname: string; search: string }, to: { pathname: string; search: string }): LeaveAttempt => ({
      pathChanges: from.pathname !== to.pathname,
      changedSearch: changedSearch(router.options.parseSearch(from.search), router.options.parseSearch(to.search)),
    }),
    [router],
  );
  // Close the question when the page changes under it, or when its host (and dialog) unmounts.
  useEffect(() => {
    let shown: HistoryLocation = router.history.location;
    const stop = router.history.subscribe(({ location, action }: { location: HistoryLocation; action: { type: string } }) => {
      const before = shown;
      shown = location;
      if (!question || (action.type !== "PUSH" && action.type !== "REPLACE")) return;
      const change = attempt(before, location);
      // A push drops the entries ahead of the page, where a held Forward would have gone.
      const { destination } = question;
      const dropsDestination = action.type === "PUSH" && destination !== undefined && destination.index > entryOf(before.state).index;
      if (change.pathChanges || dropsDestination || latest.current.blocks(change)) cancelQuestion();
    });
    return () => {
      stop();
      cancelQuestion();
    };
  }, [attempt, router]);
  useEffect(() => {
    if (!enabled) return;
    leaveChecks.add(latest);
    const onPop = (event: PopStateEvent) => {
      const page = router.history.location;
      const home = entryOf(page.state);
      const here = entryOf(window.history.state);
      // Back on the page's own entry: TanStack undoing a move another blocker refused. Its business.
      if (here.key === home.key) return;
      // A move that loses nothing (a hash, a param the page keeps) reaches the router as usual.
      if (!question && !latest.current.blocks(attempt(page, window.location))) return;
      event.stopImmediatePropagation();
      holdOn(home);
      if (question) return;
      void askToLeave(latest.current, here).then((discard) => {
        if (discard) leaveTo(here);
      });
    };
    popGuard = onPop;
    return () => {
      leaveChecks.delete(latest);
      if (popGuard === onPop) popGuard = null;
    };
  }, [attempt, enabled, router]);
  const shouldBlockFn = useCallback(
    ({ action, current, next }: { action: string; current: { pathname: string; search: unknown }; next: { pathname: string; search: unknown } }) => {
      // Back/Forward reach the router only once allowed (see `onPopState`).
      if (action !== "PUSH" && action !== "REPLACE") return false;
      if (!latest.current.blocks({ pathChanges: current.pathname !== next.pathname, changedSearch: changedSearch(current.search, next.search) })) return false;
      if (question) return true;
      return askToLeave(latest.current).then((leave) => !leave);
    },
    [],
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
