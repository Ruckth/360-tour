import { useLayoutEffect, useRef, type MouseEvent, type RefObject } from "react";

/** A second press that comes this soon after a row went was meant for that row. */
const SETTLE_MS = 500;

/**
 * For a list whose rows go when they are decided on: the rows below move up under the pointer, so presses are ignored
 * for a moment, and the keyboard goes to the next row (not onto its button) or to the heading. `ids` are the rows'
 * in the order they show.
 */
export function useRows<T extends HTMLElement>(ids: readonly string[], heading: RefObject<HTMLElement | null>) {
  const ref = useRef<T>(null);
  const before = useRef(ids);
  const goneAt = useRef(-Infinity);
  const pressed = useRef<{ place: number; id: string } | null>(null);
  const press = (place: number) => { pressed.current = ids[place] === undefined ? null : { place, id: ids[place] }; };
  useLayoutEffect(() => {
    if (before.current.some((id) => !ids.includes(id))) goneAt.current = performance.now();
    before.current = ids;
    const was = pressed.current;
    if (!was || ids.includes(was.id)) return;
    pressed.current = null;
    const rows = ref.current?.querySelectorAll("li");
    (rows?.[Math.min(was.place, rows.length - 1)] ?? heading.current)?.focus();
  });
  function onClickCapture(event: MouseEvent) {
    if (performance.now() - goneAt.current < SETTLE_MS) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const row = (event.target as Element).closest("button")?.closest("li");
    if (row) press([...ref.current?.querySelectorAll("li") ?? []].indexOf(row));
  }
  return { ref, onClickCapture, press };
}
