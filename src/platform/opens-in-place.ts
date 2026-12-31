import type { MouseEvent } from "react";

/**
 * For a link that opens its record where the list is (469): a plain click calls `open` without a page load, while Cmd, Ctrl,
 * Shift or a middle click stay the browser's, so the record can be opened in a new tab.
 */
export function opensInPlace(open: (link: HTMLAnchorElement) => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(event.currentTarget);
  };
}
