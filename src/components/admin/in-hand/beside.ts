import { focusMain } from "./Choice";

/*
 * The arrow keys: from the place in the hand to the one beside it. Read off the page, so it is the same for the day, the
 * week, the list, the villas' rows and the month.
 */

type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;
const ARROWS = { ArrowUp: ["y", -1], ArrowDown: ["y", 1], ArrowLeft: ["x", -1], ArrowRight: ["x", 1] } as const;
export type Arrow = keyof typeof ARROWS;

/**
 * Which of these places an arrow goes to, or -1. `time`: the way time runs in this view. Along it, the next place of the same
 * therapist, villa or row; across it, the closest column or row that has one, at the time closest to this.
 */
export function beside(from: Box, places: readonly Box[], arrow: Arrow, time: "x" | "y"): number {
  const [way, sign] = ARROWS[arrow], size = (box: Box, axis: "x" | "y") => axis === "x" ? box.width : box.height;
  const at = (box: Box, axis: "x" | "y") => (axis === "x" ? box.left : box.top) + size(box, axis) / 2, other = way === "x" ? "y" : "x";
  const far = (box: Box) => (at(box, way) - at(from, way)) * sign, aside = (box: Box) => Math.abs(at(box, other) - at(from, other));
  const ahead = places.map((box, i) => ({ box, i })).filter(({ box }) => size(box, way) > 0 && far(box) > (way === time ? 1 : size(from, way) / 2) && (way !== time || aside(box) < size(from, other) / 2));
  const closest = Math.min(...ahead.map(({ box }) => far(box)));
  const [next] = ahead.filter(({ box }) => way === time ? far(box) === closest : far(box) < closest + size(box, way) / 2).sort((a, b) => aside(a.box) - aside(b.box));
  return next ? next.i : -1;
}

/** Takes the place beside the one in the hand, so Enter goes on with the button. False when nothing is in the hand on this calendar. */
export function goBeside(arrow: Arrow): boolean {
  const held = [...document.querySelectorAll<HTMLElement>("[data-held-place], [data-week-held]")].find((one) => one.offsetWidth);
  if (!held) return false;
  const places = [...document.querySelectorAll<HTMLElement>("[data-empty-place], [data-week-place]")], boxes = places.map((one) => one.getBoundingClientRect());
  const week = held.matches("[data-week-held]"), i = beside(held.getBoundingClientRect(), boxes, arrow, week || held.closest("[data-slot=event-calendar-day-column]") ? "y" : "x");
  if (i < 0) return true;
  const { left, top, width } = boxes[i];
  // The week takes the whole day and looks where it was pressed; the others know which place they are.
  places[i].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: week ? 1 : 0, clientX: left + width / 2, clientY: top + 1 }));
  requestAnimationFrame(focusMain);
  return true;
}
