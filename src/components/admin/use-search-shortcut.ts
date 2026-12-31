import { useEffect, type RefObject } from "react";

/**
 * "/" puts the cursor in the page's search, except while typing in a field or with a dialog or menu open (376).
 * `scanner`: at the till a barcode may hold a "/", so a key just before or after it means it is one.
 * The listener comes after the page: nobody presses a key before it has drawn.
 */
export function useSearchShortcut(box: RefObject<HTMLInputElement | null>, enabled = true, { scanner = false } = {}) {
  useEffect(() => {
    if (!enabled) return;
    let stop: (() => void) | undefined;
    let gone = false;
    void import("./search-shortcut").then((keys) => {
      if (!gone) stop = keys.listenForSlash(box, scanner);
    }, () => {});
    return () => {
      gone = true;
      stop?.();
    };
  }, [box, enabled, scanner]);
}
