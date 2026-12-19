import { useEffect, useRef, useSyncExternalStore } from "react";

// Browser fixtures run outside the router: the page's `path` query parameter stands in for the route,
// and every other query parameter for its search params. Navigation is recorded, not performed,
// unless a fixture opts in with enableLiveNavigation(): then router.replace/push update the
// search params the page reads, so URL-driven screens (Chats, Questions) can be driven end to end.
// While a page holds unsaved work, push/replace wait for its blocker as the router's would, and a
// spec can navigate like a router link with `window.fixtureRouter.push(href)`.
const initialParams = new URLSearchParams(location.search);
const pathname = initialParams.get("path") ?? "/";
let live = false;
let currentParams = initialParams;
// Each live navigation lands at once. A push moves to the next history entry; a replace keeps it.
let settledEntry = 0;
// A fixture may make them land later, as the router's do (it commits a search update through a transition).
let commitDelayMs = 0;
const listeners = new Set<() => void>();

export function enableLiveNavigation(options: { commitDelayMs?: number } = {}) {
  live = true;
  commitDelayMs = options.commitDelayMs ?? 0;
}

type LeaveAttempt = { pathChanges: boolean; changedSearch: string[] };
type LeaveCheck = { blocks: (attempt: LeaveAttempt) => boolean; ask: (signal: AbortSignal) => Promise<boolean> };
const checks = new Set<{ current: LeaveCheck }>();
const stayListeners = new Set<() => void>();

function changedSearch(next: URLSearchParams) {
  const keys = new Set([...currentParams.keys(), ...next.keys()]);
  return [...keys].filter((key) => currentParams.getAll(key).join("\n") !== next.getAll(key).join("\n"));
}

async function navigate(href: string, options: { ignoreBlocker?: boolean } = {}, push = false) {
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
  currentParams = new URL(href, location.origin).searchParams;
  if (push) settledEntry += 1;
  listeners.forEach((listener) => listener());
}
const latestLocation = () => ({ pathname, search: currentParams.toString() });
const router = { push: (href: string, options?: { ignoreBlocker?: boolean }) => navigate(href, options, true), replace: navigate, latestLocation, back: () => undefined, forward: () => undefined, refresh: () => undefined, prefetch: () => undefined };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const readParams = () => currentParams;
const readSettledEntry = () => settledEntry;

export function usePathname() {
  return pathname;
}
export function useSearchParams() {
  return useSyncExternalStore(subscribe, readParams, readParams);
}
/** Fixtures have no pending navigations, so the page's location is the router's. */
export const usePageSearchParams = useSearchParams;
export const usePagePathname = usePathname;
export function useRouter() {
  return router;
}
/** Fixtures never load another document, so no link crosses a secret-link page boundary. */
export const crossesSecretBoundary: (href: string) => boolean = () => false;
/** The segment of `path` under `parentPath`, as the router's: `path=/admin/marketing/coupons` selects coupons. */
export function useSelectedLayoutSegment(parentPath: string) {
  const prefix = parentPath + "/";
  return pathname.startsWith(prefix) ? pathname.slice(prefix.length).split("/")[0] || null : null;
}
/** Fixtures never load another page, so no page change is ever pending or rendered. */
export function useNavigationPending() {
  return false;
}
export function usePageChange() {}
/** Fixtures never have a navigation loading: the router is always settled, on the next entry after a push. */
export function useSettledEntry() {
  return useSyncExternalStore(subscribe, readSettledEntry, readSettledEntry);
}
(window as unknown as { fixtureRouter: typeof router }).fixtureRouter = router;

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
