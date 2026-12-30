import { useRef } from "react";

/** Set on the page region while another page loads; that page places focus once it renders (AdminMain). */
export const PAGE_LOADING = "data-page-loading";

/**
 * Per loading page region (one shell): a dialog closed while its page loaded, with its opener, for a
 * navigation that ends on the same page instead. A remounted shell has a new region, so starts clean.
 */
const deferred = new WeakMap<Element, { opener: HTMLElement | null }>();

/** An element focus can go back to: never <body> (as when Safari doesn't focus a clicked button) or a removed one. */
const focusable = (element: Element | null) => (element instanceof HTMLElement && element !== document.body && element.isConnected ? element : null);

/** What opens a dialog now: what has focus, or for a menu's choice the menu's button, since the choice goes with its menu. */
export function openerNow(): HTMLElement | null {
  const active = document.activeElement, menu = active?.closest<HTMLElement>("[data-menu-button]");
  return focusable(menu ? document.getElementById(menu.dataset.menuButton!) : active);
}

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
  const region = document.querySelector(`[${PAGE_LOADING}]`);
  if (!region) return false;
  deferred.set(region, { opener: focusable(opener) });
  return true;
}

/** Once, as a navigation in `region` settles: the dialog closed while it loaded (see keepFocusOnClose), or null. */
export function takeDeferredFocus(region: Element) {
  const taken = deferred.get(region) ?? null;
  deferred.delete(region);
  return taken;
}

/**
 * A Radix dialog's autofocus handlers (Dialog, Sheet): the caller's, then, on close, keepFocusOnClose
 * with its opener: the trigger, else what had focus when it opened. Unless kept, focus goes back to the
 * opener: Radix returns it only to a trigger, and a dialog opened from code (a confirmation, the leave
 * question) has none.
 */
export function useDialogFocus({ onOpenAutoFocus, onCloseAutoFocus }: { onOpenAutoFocus?: (event: Event) => void; onCloseAutoFocus?: (event: Event) => void }) {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      const id = event.currentTarget instanceof Element ? event.currentTarget.id : "";
      const trigger = id ? [...document.querySelectorAll("[aria-controls]")].find((element) => element.getAttribute("aria-controls") === id) ?? null : null;
      opener.current = focusable(trigger) ?? openerNow();
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (!keepFocusOnClose(opener.current)) opener.current?.focus();
    },
  };
}
