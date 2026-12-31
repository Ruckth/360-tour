import { useEffect, type RefObject } from "react";
import { isTypingTarget } from "@/lib/keyboard";

/** A scanner's characters follow each other within this; a person's "/" stands alone. */
const BURST_MS = 60;

/**
 * "/" puts the cursor in the page's search, except while typing in a field or with a dialog or menu open (376).
 * `scanner`: at the till a barcode may hold a "/", so a key just before or after it means it is one.
 */
export function useSearchShortcut(box: RefObject<HTMLInputElement | null>, enabled = true, { scanner = false } = {}) {
  useEffect(() => {
    if (!enabled) return;
    let before = -Infinity;
    let waiting: number | undefined;
    function onKeyDown(event: KeyboardEvent) {
      const burst = event.timeStamp - before < BURST_MS;
      before = event.timeStamp;
      window.clearTimeout(waiting);
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if (isTypingTarget(event.target as HTMLElement | null) || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      if (scanner && burst) return;
      event.preventDefault();
      if (scanner) waiting = window.setTimeout(() => box.current?.focus(), BURST_MS);
      else box.current?.focus();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(waiting);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [box, enabled, scanner]);
}
