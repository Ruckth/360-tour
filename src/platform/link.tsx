import { useRouter as useRouterContext } from "@tanstack/react-router";
import { useEffect, useRef, type ComponentPropsWithRef, type MouseEvent } from "react";
import { useRouter } from "@/platform/navigation";

type LinkProps = Omit<ComponentPropsWithRef<"a">, "href"> & {
  href: string;
};

/** An href this app routes itself: one leading slash, not a protocol-relative `//host` or `/\host`. */
const isAppHref = (href: string) => href.startsWith("/") && !/^\/[/\\]/.test(href);

export default function Link({ href, target, onClick, onMouseEnter, onMouseLeave, onFocus, onBlur, onTouchStart, ...props }: LinkProps) {
  const router = useRouter();
  // Outside a RouterProvider (browser fixtures, isolated views) there is nothing to preload.
  const options = useRouterContext({ warn: false })?.options;
  const preloads = options?.defaultPreload === "intent" && isAppHref(href) && (!target || target === "_self") && props.download === undefined;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function cancelPreload() {
    clearTimeout(timer.current);
    timer.current = undefined;
  }
  function preload() {
    cancelPreload();
    router.prefetch(href);
  }
  // Like TanStack's <Link preload="intent">: hover and focus wait the router's preload delay, a touch preloads at once.
  function preloadSoon() {
    if (preloads) timer.current ??= setTimeout(preload, options.defaultPreloadDelay ?? 50);
  }

  function navigate(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.altKey || (target && target !== "_self") ||
        event.currentTarget.hasAttribute("download") || !isAppHref(href)) return;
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
      onTouchStart={(event) => { onTouchStart?.(event); if (preloads) preload(); }}
    />
  );
}
