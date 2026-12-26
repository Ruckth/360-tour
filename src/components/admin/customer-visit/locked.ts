/**
 * For a form (or what is around its fields) while it saves: `<form {...lockedWhile(busy)}>`. What is typed or tapped
 * by then isn't in what was sent, and goes with the form when the answer comes, so nothing more is taken.
 */
export const lockedWhile = (saving: boolean) => ({ inert: saving, "data-locked": saving || undefined });

/** Whoever goes on typing then types on the page: no letter is a shortcut meanwhile. */
export const isLocked = () => document.querySelector("[data-locked]") !== null;

let last: EventTarget | null = null;
let wanted: HTMLElement | null = null;

/** Puts the cursor in a field that may be locked just now: then it goes there as soon as the lock is off. */
export function focusWhenOpen(field: HTMLElement | null | undefined) {
  if (!field) return;
  field.focus({ preventScroll: true });
  if (field.closest("[inert]")) wanted = field;
}

// `inert` takes the cursor away. A form still there afterwards, as when the save failed, gets it back where it was.
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (event) => { last = event.target; wanted = null; });
  new MutationObserver((changes) => {
    const opened = (field: EventTarget | null): field is HTMLElement => field instanceof HTMLElement && field.isConnected && !field.closest("[inert]")
      && changes.some(({ target }) => !(target as Element).hasAttribute("data-locked") && target.contains(field));
    const at = document.activeElement;
    const field = opened(wanted) ? wanted : (!at || at === document.body) && opened(last) ? last : null;
    field?.focus({ preventScroll: true });
  }).observe(document, { subtree: true, attributeFilter: ["data-locked"] });
}
