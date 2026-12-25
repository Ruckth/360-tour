import { useLayoutEffect } from "react";

/**
 * Keeps the room a docked or stuck row of buttons takes: the page leaves that much under its end
 * (--visit-dock), and a field that is focused or scrolled to stops above the row (scroll padding).
 */
export function useDockRoom(dock: HTMLElement | null) {
  useLayoutEffect(() => {
    const bar = dock?.closest<HTMLElement>("[data-visit-dock]") ?? null;
    const root = document.documentElement;
    function place() {
      const row = bar ?? document.querySelector<HTMLElement>("[data-step-foot]");
      const box = row?.getBoundingClientRect();
      const height = box?.height ?? 0;
      // The dock stands on the tab bar: the padding reaches from its top to the foot of the screen.
      const below = bar && box && height ? window.innerHeight - box.top : height;
      root.style.setProperty("--visit-dock", bar ? `${height}px` : "0px");
      root.style.scrollPaddingBottom = below ? `${below + 8}px` : "";
    }
    place();
    const watch = new ResizeObserver(place);
    watch.observe(document.body);
    if (bar) watch.observe(bar);
    return () => {
      watch.disconnect();
      root.style.removeProperty("--visit-dock");
      root.style.scrollPaddingBottom = "";
    };
  }, [dock]);
}
