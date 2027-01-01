import { useEffect, useRef, useSyncExternalStore } from "react";

// Browser fixtures run outside the router: the page's `path` query parameter stands in for the route,
// and every other query parameter for its search params. Navigation is recorded, not performed,
// unless a fixture opts in with enableLiveNavigation(): then router.replace/push update the
// search params the page reads, so URL-driven screens (Chats, Questions) can be driven end to end.
// While a page holds unsaved work, push/replace wait for its blocker as the router's would, and a
// spec can navigate like a router link with `window.fixtureRouter.push(href)`.
// A fixture that hosts several pages opts in with enableLiveNavigation({ paths: true }): then the pathname
// follows too, links open the next page in place, and Back and Forward work.
const initialParams = new URLSearchParams(location.search);
let pathname = initialParams.get("path") ?? "/";
let live = false;
let livePaths = false;
let currentParams = initialParams;
// Each live navigation lands at once. A push moves to the next history entry; a replace keeps it.
let settledEntry = 0;
// A fixture may make them land later, as the router's do (it commits a search update through a transition).
let commitDelayMs = 0;
const listeners = new Set<() => void>();

export function enableLiveNavigation(options: { commitDelayMs?: number; paths?: boolean } = {}) {
  live = true;
  commitDelayMs = options.commitDelayMs ?? 0;
  if (!options.paths || livePaths) return;
  livePaths = true;
  // `path` carries the page's own search params (`/admin/stock/purchasing?tab=orders`), apart from the fixture's.
  const start = new URL(pathname, location.origin);
  pathname = start.pathname;
  currentParams = start.searchParams;
  history.replaceState({ ...history.state, fixtureHref: start.pathname + start.search, fixtureEntry: 0 }, "");
  window.addEventListener("popstate", ({ state }: PopStateEvent) => {
    const at = state as { fixtureHref?: string; fixtureEntry?: number } | null;
    if (at?.fixtureHref) land(at.fixtureHref, at.fixtureEntry ?? 0);
  });
}

type PageChange = { onStart: () => void; onRendered: () => void; onSettled: () => void; pagePath?: (pathname: string) => string };
const pageChanges = new Set<{ current: PageChange }>();
/** Shows `href` (live paths): the page and its search params change together, and the admin hears about it. */
function land(href: string, entry: number) {
  const url = new URL(href, location.origin);
  const from = pathname;
  const followers = [...pageChanges].map(({ current }) => current);
  followers.forEach((follower) => follower.onStart());
  pathname = url.pathname;
  currentParams = url.searchParams;
  settledEntry = entry;
  listeners.forEach((listener) => listener());
  // After React has rendered the next page, as the router's own events.
  setTimeout(() => followers.forEach(({ onRendered, onSettled, pagePath = (path) => path }) =>
    (pagePath(from) === pagePath(pathname) ? onSettled : onRendered)()), 0);
}

type LeaveAttempt = { pathChanges: boolean; changedSearch: string[] };
type LeaveCheck = { blocks: (attempt: LeaveAttempt) => boolean; ask: (signal: AbortSignal) => Promise<boolean> };
const checks = new Set<{ current: LeaveCheck }>();
const stayListeners = new Set<() => void>();

function changedSearch(next: URLSearchParams) {
  const keys = new Set([...currentParams.keys(), ...next.keys()]);
  return [...keys].filter((key) => currentParams.getAll(key).join("\n") !== next.getAll(key).join("\n"));
}

type NavigateOptions = { ignoreBlocker?: boolean; onlyWhileOn?: string; scroll?: boolean };
async function navigate(href: string, options: NavigateOptions = {}, push = false) {
  if (livePaths && options.onlyWhileOn && options.onlyWhileOn !== pathname) return;
  if (!options.ignoreBlocker) {
    const url = new URL(href, location.origin);
    const attempt = { pathChanges: url.pathname !== pathname, changedSearch: changedSearch(url.searchParams) };
    for (const { current: check } of checks) {
      if (check.blocks(attempt) && !(await check.ask(new AbortController().signal))) {
        stayListeners.forEach((listener) => listener());
        return;
      }
    }
  }
  document.body.dataset.navigation = href;
  window.dispatchEvent(new CustomEvent("fixture-navigation", { detail: href }));
  if (!live) return;
  if (commitDelayMs) await new Promise((resolve) => setTimeout(resolve, commitDelayMs));
  if (livePaths) {
    const entry = settledEntry + (push ? 1 : 0);
    // The address keeps the fixture's own params, so a reload opens the page staff were on (on fresh data).
    const address = new URL(location.href);
    address.searchParams.set("path", href);
    const changesPage = new URL(href, location.origin).pathname !== pathname;
    // What `closeAddressPanel` reads, as the app's own history keeps it.
    const over = push ? changesPage ? undefined : pathname + (currentParams.size ? `?${currentParams}` : "") : history.state?.__openedOver;
    history[push ? "pushState" : "replaceState"]({ fixtureHref: href, fixtureEntry: entry, ...(over === undefined ? {} : { __openedOver: over }) }, "", address);
    land(href, entry);
    if (changesPage && options.scroll !== false) window.scrollTo(0, 0);
    return;
  }
  currentParams = new URL(href, location.origin).searchParams;
  if (push) settledEntry += 1;
  listeners.forEach((listener) => listener());
}
const latestLocation = () => ({ pathname, search: currentParams.toString() });
/** The router every fixture page uses, also as `window.fixtureRouter`. */
export const fixtureRouter = {
  push: (href: string, options?: NavigateOptions) => navigate(href, options, true), replace: (href: string, options?: NavigateOptions) => navigate(href, options), latestLocation,
  /** The browser's own entries, so Back leaves a step here too. */
  pushStep: (state: object) => history.pushState({ ...history.state, ...state }, ""),
  /** Recorded like a navigation (`data-navigation`); a live fixture follows it. */
  replaceSearch: (search: string) => void navigate(`${pathname}?${search}`),
  back: () => { if (livePaths) history.back(); }, forward: () => { if (livePaths) history.forward(); }, refresh: () => undefined, prefetch: () => undefined,
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const readParams = () => currentParams;
const readPathname = () => pathname;
const readSettledEntry = () => settledEntry;

export function usePathname() {
  return useSyncExternalStore(subscribe, readPathname, readPathname);
}
export function useSearchParams() {
  return useSyncExternalStore(subscribe, readParams, readParams);
}
/** Fixtures have no pending navigations, so the page's location is the router's. */
export const usePageSearchParams = useSearchParams;
export const usePagePathname = usePathname;
export function useRouter() {
  return fixtureRouter;
}
/** Fixture panels take no steps in history, so this is the browser's own Back. */
export const goBack = () => window.history.back();
/** Fixtures never load another document, so no link crosses a secret-link page boundary. */
export const crossesSecretBoundary: (href: string) => boolean = () => false;
/** The segment of `path` under `parentPath`, as the router's: `path=/admin/marketing/coupons` selects coupons. */
export function useSelectedLayoutSegment(parentPath: string) {
  const pathname = usePathname();
  const prefix = parentPath + "/";
  return pathname.startsWith(prefix) ? pathname.slice(prefix.length).split("/")[0] || null : null;
}
/** Another page renders at once, so no page change is ever pending. */
export function useNavigationPending() {
  return false;
}
/** Follows page changes, which only fixtures with live paths have. */
export function usePageChange(handlers: PageChange) {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  useEffect(() => {
    pageChanges.add(latest);
    return () => {
      pageChanges.delete(latest);
    };
  }, []);
}
/** Fixtures never have a navigation loading: the router is always settled, on the next entry after a push. */
export function useSettledEntry() {
  return useSyncExternalStore(subscribe, readSettledEntry, readSettledEntry);
}
(window as unknown as { fixtureRouter: typeof fixtureRouter }).fixtureRouter = fixtureRouter;

/** The router's blocker: fixture navigations wait for it, and reload or close is prevented. */
export function useNavigationBlocker(enabled: boolean, check: LeaveCheck) {
  const latest = useRef(check);
  useEffect(() => {
    latest.current = check;
  });
  useEffect(() => {
    if (!enabled) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    checks.add(latest);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      checks.delete(latest);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [enabled]);
}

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
