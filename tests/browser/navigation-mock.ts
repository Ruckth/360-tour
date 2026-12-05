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
const listeners = new Set<() => void>();

export function enableLiveNavigation() {
  live = true;
}

type LeaveAttempt = { pathChanges: boolean; searchChanges: boolean };
const blockers = new Set<{ current: (attempt: LeaveAttempt) => Promise<boolean> }>();

async function navigate(href: string, options: { ignoreBlocker?: boolean } = {}) {
  if (!options.ignoreBlocker) {
    const url = new URL(href, location.origin);
    const attempt = { pathChanges: url.pathname !== pathname, searchChanges: url.searchParams.toString() !== currentParams.toString() };
    for (const blocker of blockers) if (await blocker.current(attempt)) return;
  }
  document.body.dataset.navigation = href;
  window.dispatchEvent(new CustomEvent("fixture-navigation", { detail: href }));
  if (!live) return;
  currentParams = new URL(href, location.origin).searchParams;
  listeners.forEach((listener) => listener());
}
const latestLocation = () => ({ pathname, search: currentParams.toString() });
const router = { push: navigate, replace: navigate, latestLocation, back: () => undefined, forward: () => undefined, refresh: () => undefined, prefetch: () => undefined };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const readParams = () => currentParams;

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
export function useSelectedLayoutSegment() {
  return null;
}
/** Fixtures never load another page, so no page change is ever pending or rendered. */
export function useNavigationPending() {
  return false;
}
export function usePageChange() {}
(window as unknown as { fixtureRouter: typeof router }).fixtureRouter = router;

/** The router's blocker: fixture navigations wait for it, and reload or close is prevented. */
export function useNavigationBlocker(enabled: boolean, shouldBlock: (attempt: LeaveAttempt) => Promise<boolean>) {
  const latest = useRef(shouldBlock);
  useEffect(() => {
    latest.current = shouldBlock;
  });
  useEffect(() => {
    if (!enabled) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    blockers.add(latest);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      blockers.delete(latest);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [enabled]);
}
