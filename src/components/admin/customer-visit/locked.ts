/**
 * For a form (or what is around its fields) while it saves: `<form {...lockedWhile(busy)}>`. What is typed or tapped
 * by then isn't in what was sent, and goes with the form when the answer comes, so nothing more is taken.
 */
export const lockedWhile = (saving: boolean) => ({ inert: saving, "data-locked": saving || undefined });

/** Whoever goes on typing then types on the page: no letter is a shortcut meanwhile. */
export const isLocked = () => document.querySelector("[data-locked]") !== null;

// `inert` takes the cursor away. A form still there afterwards, as when the save failed, gets it back where it was.
if (typeof document !== "undefined") {
  let last: EventTarget | null = null;
  document.addEventListener("focusin", (event) => { last = event.target; });
  new MutationObserver((changes) => {
    const at = document.activeElement;
    if (at && at !== document.body || !(last instanceof HTMLElement) || !last.isConnected) return;
    if (changes.some(({ target }) => !(target as Element).hasAttribute("data-locked") && target.contains(last as HTMLElement))) last.focus({ preventScroll: true });
  }).observe(document, { subtree: true, attributeFilter: ["data-locked"] });
}
