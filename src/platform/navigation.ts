import { createBrowserHistory, deepEqual, useBlocker, useRouter as useTanstackRouter, useRouterState, useSearch, type AnyRouter, type HistoryLocation } from "@tanstack/react-router";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef } from "react";
import { isSecretPath } from "@/start-app/guest/secret-route";
import type { Href } from "./href";
import { installPanelHistory, pageMoved, panelMoving, panelPop, panelsResume, writePage, type HistoryWrite } from "./panel-history";
import { stringifyUrlSearch } from "./search";

/**
 * `onlyWhileOn`: drop the navigation once the router has left that path or is on its way to another.
 * Every write from an effect, or from a timer or promise an effect started, passes the page's own path
 * (the `navigation/no-effect-url-writes` lint rule): the page is still on screen while the next one
 * loads, and its write would abort that navigation.
 * `ignoreBlocker`: skip the unsaved-changes prompt, for a URL change made after saving or after the
 * editor already asked (see `useUnsavedGuard`).
 */
type NavigationOptions = { scroll?: boolean; onlyWhileOn?: string; ignoreBlocker?: boolean };

export { goBack, pageSettled } from "./panel-history";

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
let question: { asked: AbortController; destination?: Entry; held?: Hold } | null = null;

/**
 * Asks once. Leaving needs Discard, given while the question still applied. For a held Back/Forward
 * the dialog opens only once the browser is back on the page's entry, and Discard goes to `destination`.
 */
async function askToLeave(check: LeaveCheck, held?: Hold, destination?: Entry) {
  const asked = { asked: new AbortController(), destination, held };
  question = asked;
  const { signal } = asked.asked;
  try {
    const back = !held || (await held.returned);
    const leave = back && !signal.aborted && (await check.ask(signal)) && !signal.aborted;
    if (!leave) for (const listener of stayListeners) listener();
    // The guard gave up on its way back (see `abandon`): Discard lets the router follow the browser.
    if (leave && held?.lost) follow();
    else if (leave && held && destination) leaveTo(held, destination);
    // Moves held while the dialog was open end once they pause.
    else if (hold) wait(hold);
    // A Back/Forward pressed while the dialog was open can arrive after it closed: it is held too.
    else if (!leave && guarded && !signal.aborted) wait((hold = newHold(browserEntry())));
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

/**
 * Asks before a navigation that leaves the app (or, with `reloadDocument`, this document), then lets the
 * router load it without the browser asking again.
 */
async function leaveDocument(router: AnyRouter, href: string, replace: boolean, { reloadDocument = false, ignoreBlocker = false } = {}) {
  if (!ignoreBlocker) for (const { current: check } of leaveChecks) {
    if (question) return;
    if (check.blocks({ pathChanges: true, changedSearch: [] }) && !(await askToLeave(check))) return;
  }
  // Pass reloadDocument only when asked, so ordinary leaves keep main's call shape.
  void router.navigate({ href, replace, ignoreBlocker: true, ...(reloadDocument ? { reloadDocument: true } : {}) });
}

/** The search params whose values differ between two parsed search objects. */
function changedSearch(current: unknown, next: unknown) {
  const before = (current ?? {}) as Record<string, unknown>;
  const after = (next ?? {}) as Record<string, unknown>;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !deepEqual(before[key], after[key]));
}

/**
 * A history entry: TanStack's id and number for it, kept in its `history.state`, and `at`, the
 * browser's own, where it has the Navigation API. TanStack's can mislead: an entry it never wrote (a
 * fragment typed in the address bar, a plain `#anchor`) has neither, and TanStack numbers the entries
 * after one from 0 again, so two entries can share a number.
 */
function entryOf(state: unknown, href: string, browser?: NavigationHistoryEntry | null) {
  const tanstack = state as { __TSR_key?: string; key?: string; __TSR_index?: number } | null;
  const at = browser && browser.index >= 0 ? { key: browser.key, index: browser.index } : undefined;
  return { key: tanstack?.__TSR_key ?? tanstack?.key, index: tanstack?.__TSR_index ?? 0, href, at };
}
type Entry = ReturnType<typeof entryOf>;
/** The Navigation API, where the browser has it (the DOM types name only its entries). */
const browserNavigation = () => (window as Window & { navigation?: EventTarget & { currentEntry: NavigationHistoryEntry | null } }).navigation;
/** The entry the browser is on. */
const browserEntry = () => entryOf(window.history.state, window.location.href, browserNavigation()?.currentEntry);
/** Whether two entries are the same one: by the browser's key, else TanStack's, else by URL when neither has one. */
function same(a: Entry, b: Entry) {
  if (a.at && b.at) return a.at.key === b.at.key;
  return a.key === undefined && b.key === undefined ? a.href === b.href : a.key === b.key;
}
/** How many entries `to` is ahead of `from`: by the browser's count where both have one, else TanStack's. */
const distance = (from: Entry, to: Entry) => (from.at && to.at ? to.at.index - from.at.index : to.index - from.index);
// The entry the browser has just left (Navigation API), which is the page's when a Back/Forward is heard.
let left: NavigationHistoryEntry | null = null;
/** The router's page entry, with the browser's position for it when the browser has just left it. */
const pageEntry = (page: HistoryLocation) =>
  entryOf(page.state, page.href, left?.url === new URL(page.href, window.location.href).href ? left : null);

/**
 * How long history moves must pause before the guard moves again after they crossed. Browsers queue
 * Back/Forward and make each one from wherever the browser is by then, so a move made while another
 * is on its way lands on the wrong entry.
 */
const SETTLE_MS = 60;
/** How many moves the guard makes for one way back, or for one Discard, before it gives up (see `abandon`). */
const MAX_TRIES = 3;

/**
 * A held Back/Forward. It starts at a move the guard keeps from the router, and the guard moves the
 * browser straight back to the page's entry. The question opens only once the browser is back there,
 * so while it is open the address, the router and the page all show the page, and URL writes and
 * reload act on it. Until the hold ends every move belongs to it and goes back too: a press while the
 * question is open never asks again, and Discard still goes where the first press went. URL writes
 * made in the moment the browser is elsewhere wait, and are made on the page's entry once it is back.
 * The hold ends once the browser is back with no question open and moves have paused, or when
 * Discard's own move lands on its entry: the router hears only that move. Discard moves once moves
 * have paused, so a press still on its way lands first and is held like any other. A navigation that
 * changes the page cancels a Discard still to come.
 *
 * Every recovery is bounded: when the guard can't steer the browser within `MAX_TRIES` moves (an
 * entry that is gone, or one it can't tell apart), or the page has nothing left to lose with no
 * question open, it gives up (`abandon`). With nothing to lose the router follows the browser; with
 * work to lose the page stays and asks, and only Discard lets the router follow.
 *
 * Known limits, left as they are: without the Navigation API the guard has only TanStack's numbers,
 * which an entry TanStack never wrote throws off (see `entryOf`), so it can give up on the way back.
 * Then the page keeps its work and asks while the address shows where the browser is, and Keep editing
 * leaves the address there. A Back pressed within `SETTLE_MS` of Discard's move can take the browser
 * one entry further.
 */
type Hold = {
  /** The page's entry, which the router never left. Writes made on it keep it current. */
  home: Entry;
  /** URL writes (pushState/replaceState) made while the browser was elsewhere, in order. */
  writes: (() => void)[];
  /** Where the guard's move on its way goes. */
  moving?: Entry;
  /** Runs `settle` once moves pause. */
  timer?: ReturnType<typeof setTimeout>;
  /** Discard: the entry to go to. */
  leaving?: Entry;
  /** The guard's moves since the browser was last back home, or since Discard. */
  tries: number;
  /** The guard gave up away from home with work on the page, which stays (see `abandon`). */
  lost?: boolean;
  /** True once the browser is back home; false if the hold ended first. */
  returned: Promise<boolean>;
  arrive: (back: boolean) => void;
};
let hold: Hold | null = null;
// Whether the app's history is the guarded one, which holds Back/Forward (see `createGuardedHistory`).
let guarded = false;
// The mounted blocker's check for a Back/Forward while nothing is held, which may start a hold.
// True when it holds the move.
let popGuard: (() => boolean) | null = null;

function newHold(home: Entry): Hold {
  let arrive!: (back: boolean) => void;
  const returned = new Promise<boolean>((resolve) => {
    arrive = resolve;
  });
  return { home, writes: [], tries: 0, returned, arrive };
}

/**
 * With no move of the guard's on its way: takes the browser back to the page's entry and makes the
 * writes that waited there. Then, once moves have `paused`, makes Discard's move, or ends the hold
 * if no question is open.
 */
function steer(held: Hold, paused = false) {
  if (!same(browserEntry(), held.home)) return move(held, held.home);
  for (const write of held.writes.splice(0)) write();
  held.arrive(true);
  if (!held.leaving) held.tries = 0;
  if (!held.leaving && question) return;
  if (!paused) wait(held);
  else if (held.leaving) move(held, held.leaving);
  else end(held);
}

function move(held: Hold, to: Entry) {
  const delta = distance(browserEntry(), to);
  // The entry is gone (and `go(0)` would reload), or it can't be reached: give up.
  if (!delta || ++held.tries > MAX_TRIES) return abandon(held);
  held.moving = to;
  wait(held);
  window.history.go(delta);
}

function wait(held: Hold) {
  clearTimeout(held.timer);
  held.timer = setTimeout(() => settle(held), SETTLE_MS);
}

/** Moves have paused: steer from wherever the browser is, even if the guard's move went nowhere. */
function settle(held: Hold) {
  held.moving = undefined;
  steer(held, true);
}

function end(held: Hold) {
  clearTimeout(held.timer);
  held.arrive(false);
  if (hold !== held) return;
  hold = null;
  panelsResume();
}

// While the router follows the browser after the guard gave up: the guard lets that move through.
let following = false;

/** A mounted check with work that leaving the page would lose. */
const losingCheck = () => [...leaveChecks].map(({ current }) => current).find((check) => check.blocks({ pathChanges: true, changedSearch: [] }));

/**
 * Gives up a hold the guard can't finish: nothing is held any more. On the page's own entry, the page
 * simply stays. Elsewhere, a page with nothing to lose lets the router follow the browser, so the
 * address and the page agree. A page with work stays, and asks (or keeps asking) where the browser is:
 * Keep editing keeps it, and Discard lets the router follow.
 */
function abandon(held: Hold) {
  const away = !same(browserEntry(), held.home);
  const check = away ? losingCheck() : undefined;
  if (check) {
    held.lost = true;
    held.arrive(true);
  }
  end(held);
  if (check) {
    if (!question) void askToLeave(check, held);
    return;
  }
  cancelQuestion();
  if (away) follow();
}

/** The router follows the browser to wherever it is, with nothing held. */
function follow() {
  if (hold) end(hold);
  following = true;
  try {
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  } finally {
    following = false;
    pageMoved();
  }
}

/** Discard on a held Back/Forward: one move to `destination`, made from the page's entry once moves pause. */
function leaveTo(held: Hold, destination: Entry) {
  if (hold !== held) return;
  held.leaving = destination;
  held.tries = 0;
  if (!held.moving) steer(held);
}

function onPopState(event: PopStateEvent) {
  if (following) return;
  // Between a page and its open panels (see `panel-history.ts`): neither the guard nor the router hears it.
  const panels = (!hold || panelMoving()) && panelPop();
  if (panels === true) return event.stopImmediatePropagation();
  const held = hold;
  if (!held) {
    if (panels !== "unasked" && popGuard?.()) event.stopImmediatePropagation();
    else pageMoved();
    return;
  }
  const here = browserEntry();
  // Discard's own move lands on its entry: the router follows it, with every waiting write made on
  // the page's entry. Any other move, even to that entry, is held.
  if (held.leaving && held.moving === held.leaving && same(here, held.leaving) && !held.writes.length) {
    end(held);
    return pageMoved();
  }
  event.stopImmediatePropagation();
  // The guard's move landed where it went, or none was on its way: steer from here.
  if (!held.moving || same(here, held.moving)) {
    held.moving = undefined;
    clearTimeout(held.timer);
    steer(held);
  }
  // Moves crossed: steer once they pause, from wherever the browser is then.
  else wait(held);
}

/**
 * The app's browser history (`getRouter`), with the leave guard's popstate listener ahead of
 * TanStack's. Browsers run a window's listeners in the order they were added, capture or not, and a
 * held Back/Forward must never reach the router (see `Hold`). On the server, undefined: the router's
 * own history.
 */
export function createGuardedHistory() {
  if (typeof window === "undefined") return undefined;
  if (!guarded) {
    window.addEventListener("popstate", onPopState, { capture: true });
    // Fired before popstate, with the entry the browser is leaving.
    browserNavigation()?.addEventListener("currententrychange", (event) => {
      left = (event as Event & { from: NavigationHistoryEntry }).from;
    });
  }
  guarded = true;
  const history = createBrowserHistory();
  installPanelHistory({
    write: (method, state, url) => History.prototype[method].call(window.history, state, "", url),
    entry: browserEntry,
    distance,
    // Nor while it asks from another entry it couldn't get back from: that one is not the page's.
    held: () => hold !== null || question?.held?.lost === true,
    returnTo(entry, crossed) {
      const held = (hold = newHold(entry));
      if (crossed) wait(held);
      else steer(held);
    },
  });
  for (const method of ["pushState", "replaceState"] as const) {
    // TanStack's own, which tells the router about writes made by other code.
    const write = window.history[method];
    window.history[method] = (data: unknown, unused: string, url?: string | URL | null) => {
      // TanStack's own write has told the router already, so it stays quiet when it is made, even later.
      const quiet = history._ignoreSubscribers ?? false;
      const writeQuiet: HistoryWrite = (_method, state, to) => {
        const before = history._ignoreSubscribers;
        history._ignoreSubscribers = quiet;
        write.call(window.history, state, unused, to);
        history._ignoreSubscribers = before;
      };
      const make = () => {
        const from = browserEntry();
        const page = withoutTrailingSlash(window.location.pathname);
        writePage(method, data, url, writeQuiet, quiet);
        if (!hold) return;
        hold.home = browserEntry();
        // A navigation to another page wins over a Discard still to come, even once the page is clean,
        // and a push drops the entries ahead, where Discard may have been going.
        const otherPage = withoutTrailingSlash(window.location.pathname) !== page;
        if (otherPage || (method === "pushState" && hold.leaving && distance(from, hold.leaving) > 0)) hold.leaving = undefined;
      };
      const held = hold;
      if (!held || (!held.writes.length && same(browserEntry(), held.home))) return make();
      held.writes.push(make);
    };
  }
  const destroy = history.destroy;
  history.destroy = () => {
    if (hold) end(hold);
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
 * The position in history of the entry the router has settled on (TanStack's index), or null while a
 * navigation or a search update loads. Back, Forward and a push move it; a replace (a page writing its
 * own URL) keeps it. For work that waits until staff's navigation is over, and for a page whose local
 * state takes the URL's values only when staff move to another entry.
 *
 * Known limit: a `#fragment` typed into the address bar adds an entry with the same index as the one
 * before it, so Back or Forward between those two entries doesn't count as a move.
 */
export function useSettledEntry() {
  return useRouterState({ select: (state) => (state.status === "idle" ? state.resolvedLocation?.state.__TSR_index ?? 0 : null) });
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

/**
 * A secret-link page (shop plan W13a-1) is always its own document: going to it or leaving it loads a
 * new page, never a client navigation or a prefetch. So it starts with its private response headers
 * (no referrer from its first request on), no loader or prefetch request ever carries its address, and
 * leaving it drops that address from the router. A change of fragment alone stays in the page.
 */
export function crossesSecretBoundary(href: string) {
  if (typeof window === "undefined") return false;
  const target = new URL(href, window.location.href);
  if (target.origin !== window.location.origin) return false;
  const here = window.location;
  if (target.pathname === here.pathname && target.search === here.search) return false;
  return isSecretPath(target.pathname) || isSecretPath(here.pathname);
}

/** Whether a prefetch of `target` would load a secret-link page or run from one (its address would be the referrer). */
function touchesSecretPage(target: URL) {
  return isSecretPath(target.pathname) || (typeof window !== "undefined" && isSecretPath(window.location.pathname));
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
      // Going to or leaving a secret-link page loads a new document (see `crossesSecretBoundary`).
      if (crossesSecretBoundary(href)) return void leaveDocument(router, href, replace, { reloadDocument: true, ignoreBlocker: options.ignoreBlocker });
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
      push: (href: Href, options?: NavigationOptions) => navigate(href, false, options),
      replace: (href: Href, options?: NavigationOptions) => navigate(href, true, options),
      /**
       * One more entry on this same page, for a step of a form: Back leaves it (or `goBack()`). `state` is kept in
       * `history.state` of the entry with what the one below holds. Nothing loads and the page doesn't scroll.
       */
      pushStep: (state: Record<string, unknown>) => void router.navigate({
        href: window.location.pathname + window.location.search + window.location.hash,
        state: (below: object) => ({ ...below, ...state }),
        resetScroll: false,
        hashScrollIntoView: false,
      }),
      /** Rewrites this page's own search in place: no new Back step, what `history.state` holds is kept. */
      replaceSearch: (search: string) => void router.navigate({
        href: window.location.pathname + (search ? `?${search}` : "") + window.location.hash,
        replace: true,
        state: (current: object) => ({ ...current }),
        resetScroll: false,
        hashScrollIntoView: false,
      }),
      /** Where the router is, or is heading during a pending navigation. `search` has no leading "?". */
      latestLocation,
      prefetch(href: Href) {
        const url = new URL(href, router.origin);
        // Never prefetch a secret-link page, nor anything from one, not even the page itself.
        if (url.origin !== router.origin || touchesSecretPage(url)) return;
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
 * and the browser goes straight back to the page's entry. The question opens once it is there (by the
 * browser's own key where it has the Navigation API, else TanStack's), so the address and the page
 * agree while staff decide. Discard then moves to the entry the first press reached, and only that move
 * reaches the router.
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
      const dropsDestination = action.type === "PUSH" && destination !== undefined && distance(entryOf(before.state, before.href), destination) > 0;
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
    const onPop = () => {
      const page = router.history.location;
      const home = pageEntry(page);
      const here = browserEntry();
      // Back on the page's own entry: TanStack undoing a move another blocker refused. Its business.
      if (same(here, home)) return false;
      // A move that loses nothing (a hash, a param the page keeps) reaches the router as usual.
      if (!question && !latest.current.blocks(attempt(page, window.location))) return false;
      const held = (hold = newHold(home));
      // One question at a time: while another is open, this move only goes back.
      if (!question) void askToLeave(latest.current, held, here);
      steer(held);
      return true;
    };
    popGuard = onPop;
    return () => {
      leaveChecks.delete(latest);
      if (popGuard === onPop) popGuard = null;
      // Nothing left to lose: a hold with no question open and no Discard on its way gives up. (A
      // Discard finishes or gives up within `MAX_TRIES` moves.)
      if (hold && !question && !hold.leaving) abandon(hold);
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
