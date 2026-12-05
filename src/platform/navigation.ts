import { useRouter as useTanstackRouter, useRouterState, useSearch, type AnyRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import { stringifyUrlSearch } from "./search";

/** `onlyWhileOn`: drop the navigation once the router has left that path or is on its way to another. */
type NavigationOptions = { scroll?: boolean; onlyWhileOn?: string };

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

export function useSelectedLayoutSegment(parentPath: string) {
  const pathname = usePathname();
  const prefix = parentPath + "/";
  return pathname.startsWith(prefix) ? pathname.slice(prefix.length).split("/")[0] || null : null;
}

/** `/admin/chats/` and `/admin/chats` are the same page. */
const withoutTrailingSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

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
        void router.preloadRoute({ to: url.pathname, href: url.pathname + url.search + url.hash });
      },
    };
  }, [router]);
}
