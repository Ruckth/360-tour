import { useLayoutEffect, type RefObject } from "react";

/**
 * While `on`, hides what is drawn outside the app's tree (panels, notices, an open photo), which hiding the
 * page itself leaves. `later`: also what opens meanwhile, when nothing drawn by `own` opens a panel itself.
 * Afterwards the cursor goes back to where it was.
 */
export function useHideRest(own: RefObject<HTMLElement | null>, on: boolean, later = false) {
  useLayoutEffect(() => {
    if (!on) return;
    const cursor = document.activeElement;
    const hidden: HTMLElement[] = [];
    const hide = () => {
      for (const node of document.body.children) if (node instanceof HTMLElement && !node.contains(own.current) && !node.inert && !node.hidden) {
        node.inert = true; node.hidden = true;
        hidden.push(node);
      }
    };
    hide();
    const watch = new MutationObserver(hide);
    if (later) watch.observe(document.body, { childList: true });
    return () => {
      watch.disconnect();
      for (const node of hidden) { node.inert = false; node.hidden = false; }
      requestAnimationFrame(() => { if (cursor instanceof HTMLElement && cursor.isConnected && document.activeElement === document.body) cursor.focus({ preventScroll: true }); });
    };
  }, [own, on, later]);
}
