/** Set on the page region while another page loads; that page places focus once it renders (AdminMain). */
export const PAGE_LOADING = "data-page-loading";

/**
 * For a closing dialog or sheet (its onCloseAutoFocus): whether focus should stay where it is instead of
 * going back to the opener. It stays when the dialog's choice opened another page, which places focus
 * once it renders, or when focus has already moved on. The dialog is gone by then, so anything still
 * focused is outside it.
 */
export function focusMovedOn(): boolean {
  const active = document.activeElement;
  return (active !== null && active !== document.body) || document.querySelector(`[${PAGE_LOADING}]`) !== null;
}

/**
 * A dialog's onCloseAutoFocus that, after the dialog's own handler, keeps focus where it is instead of
 * returning it to the opener when `focusMovedOn()`: a choice in the dialog that opens another page
 * (Approvals → Held goods) ends on that page's heading, not on the opener.
 */
export function keepMovedFocus(onCloseAutoFocus?: (event: Event) => void) {
  return (event: Event) => {
    onCloseAutoFocus?.(event);
    if (!event.defaultPrevented && focusMovedOn()) event.preventDefault();
  };
}
