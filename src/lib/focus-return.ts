import { useRef } from "react";

/** Set on the page region while another page loads; that page places focus once it renders (AdminMain). */
export const PAGE_LOADING = "data-page-loading";

/** A dialog closed while a page loaded, with its opener: for a navigation that ends on the same page instead. */
let deferred: { opener: HTMLElement | null } | null = null;

/**
 * For a closing dialog or sheet: whether focus should stay where it is instead of going back to its
 * opener. It stays when it has already moved on (the dialog is gone, so it is outside it), or while
 * another page loads: that page places focus once it renders, so a choice that opened it (Approvals →
 * Held goods) ends on its heading. Should the navigation end on the page already on screen instead
 * (Back, or it was dropped), the opener gets focus then (`takeDeferredFocus`).
 */
export function keepFocusOnClose(opener: Element | null): boolean {
  const active = document.activeElement;
  if (active && active !== document.body) return true;
  if (!document.querySelector(`[${PAGE_LOADING}]`)) return false;
  deferred = { opener: opener instanceof HTMLElement ? opener : null };
  return true;
}

/** Once, as a navigation settles: the dialog closed while it loaded (see keepFocusOnClose), or null. */
export function takeDeferredFocus() {
  const taken = deferred;
  deferred = null;
  return taken;
}

/**
 * A Radix dialog's autofocus handlers (Dialog, Sheet): the caller's, then, on close, keepFocusOnClose
 * with the element that had focus when the dialog opened.
 */
export function useDialogFocus({ onOpenAutoFocus, onCloseAutoFocus }: { onOpenAutoFocus?: (event: Event) => void; onCloseAutoFocus?: (event: Event) => void }) {
  const opener = useRef<Element | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      opener.current = document.activeElement;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      if (!event.defaultPrevented && keepFocusOnClose(opener.current)) event.preventDefault();
    },
  };
}
