/** The boxes a count is typed in, in the order they stand on the page. */
const ENTRIES = "input[data-count-entry]:not(:disabled)";

export const entryOf = (target: EventTarget | null) =>
  target instanceof HTMLInputElement && target.matches(ENTRIES) ? target : null;

/** None after a box that has left the page, rather than the first one. */
export function nextEntry(from: HTMLInputElement) {
  const boxes = [...document.querySelectorAll<HTMLInputElement>(ENTRIES)];
  const at = boxes.indexOf(from);
  return at < 0 ? null : boxes[at + 1] ?? null;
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

/**
 * Read-only until the person taps the box: no key, paste or dictation changes it meanwhile, and the keyboard can stay
 * up. Only a click gives it back, as a finger that scrolls from the box starts with the same events as a tap.
 */
export function lockUntilTapped(box: HTMLInputElement) {
  if (box.readOnly) return;
  box.readOnly = true;
  box.addEventListener("click", () => { box.readOnly = false; }, { once: true });
}

/** A key that would have changed the count. Android's keyboard often names none. */
export const typesInBox = ({ key }: KeyboardEvent) => key.length === 1 || key === "Backspace" || key === "Delete" || key === "Unidentified";
