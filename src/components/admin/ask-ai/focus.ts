/**
 * Whether the page may move focus now. A late answer (a card that arrived, a Confirm that finished) moves focus to
 * its result only when focus is on the page itself or on a button the person just pressed; it never takes focus from
 * a field they have since started typing in.
 */
export function canTakeFocus(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return true;
  return !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement || active.isContentEditable);
}
