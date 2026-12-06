import { useRouter as useRouterContext } from "@tanstack/react-router";
import { useEffect, useRef, type ComponentPropsWithRef, type MouseEvent } from "react";
import { crossesSecretBoundary, useRouter } from "@/platform/navigation";

type LinkProps = Omit<ComponentPropsWithRef<"a">, "href"> & {
  href: string;
  /** Preload the page on hover, focus or touch (default). Off for links whose page costs a server round trip each, in long lists. */
  preload?: boolean;
};

/** An href this app routes itself: one leading slash, not a protocol-relative `//host` or `/\host`. */
const isAppHref = (href: string) => href.startsWith("/") && !/^\/[/\\]/.test(href);

export default function Link({ href, target, preload = true, onClick, onMouseEnter, onMouseLeave, onFocus, onBlur, onTouchStart, ...props }: LinkProps) {
  const router = useRouter();
  // Outside a RouterProvider (browser fixtures, isolated views) there is nothing to preload.
  const options = useRouterContext({ warn: false })?.options;
  const preloads = preload && options?.defaultPreload === "intent" && isAppHref(href) && (!target || target === "_self") && props.download === undefined;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  function cancelPreload() {
    clearTimeout(timer.current);
    timer.current = undefined;
  }
  // A waiting preload is for this destination only: drop it when the link points elsewhere, stops preloading or unmounts.
  useEffect(() => cancelPreload, [href, preloads]);

  function preloadNow() {
    cancelPreload();
    router.prefetch(href);
  }
  // Like TanStack's <Link preload="intent">: hover and focus wait the router's preload delay, a touch preloads at once.
  function preloadSoon() {
    if (preloads) timer.current ??= setTimeout(preloadNow, options.defaultPreloadDelay ?? 50);
  }

  function navigate(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.altKey || (target && target !== "_self") ||
        event.currentTarget.hasAttribute("download") || !isAppHref(href) ||
        // The browser loads a secret-link page, or leaves one, as a new document.
        crossesSecretBoundary(href)) return;
    event.preventDefault();
    cancelPreload();
    router.push(href);
  }

  return (
    <a
      {...props}
      href={href}
      target={target}
      onClick={navigate}
      onMouseEnter={(event) => { onMouseEnter?.(event); preloadSoon(); }}
      onFocus={(event) => { onFocus?.(event); preloadSoon(); }}
      onMouseLeave={(event) => { onMouseLeave?.(event); cancelPreload(); }}
      onBlur={(event) => { onBlur?.(event); cancelPreload(); }}
      onTouchStart={(event) => { onTouchStart?.(event); if (preloads) preloadNow(); }}
    />
  );
}
