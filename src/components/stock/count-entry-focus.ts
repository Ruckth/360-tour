/** The boxes a count is typed in, in the order they stand on the page. */
const ENTRIES = "input[data-count-entry]:not(:disabled)";

export const entryOf = (target: EventTarget | null) =>
  target instanceof HTMLInputElement && target.matches(ENTRIES) ? target : null;

export function nextEntry(from: HTMLInputElement) {
  const boxes = [...document.querySelectorAll<HTMLInputElement>(ENTRIES)];
  return boxes[boxes.indexOf(from) + 1] ?? null;
}

/** Moves to the next count box, ready to type over. False when there is none. */
export function focusNextEntry(from: HTMLInputElement) {
  const next = nextEntry(from);
  next?.focus();
  next?.select();
  return next !== null;
}

/** Scrolls the box clear of the lowest `px` of the page, only as far as it must. */
export function keepClearOf(box: HTMLInputElement, px: number) {
  box.style.scrollMarginBottom = `${px}px`;
  box.scrollIntoView({ block: "nearest" });
}

/** While read-only, no key, paste or dictation changes the box, and the keyboard can stay up. */
export function lockBox(box: HTMLInputElement, locked: boolean) {
  box.readOnly = locked;
}
