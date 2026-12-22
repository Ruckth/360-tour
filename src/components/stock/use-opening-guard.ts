import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * For a sheet that can post as it stands: the second tap of a double tap on the button that opened it must not post.
 * Ask on submit; `true` (ignore it) when the tap or key behind it was made less than `delayMs` after the sheet, ready,
 * was first on screen, however late the data arrived or a busy page got to the tap.
 */
export function useOpeningGuard(ready: boolean, delayMs = 700): () => boolean {
  /** Unset until ready; Infinity until that frame is on screen. */
  const shownAt = useRef<number>(undefined);
  const pressedAt = useRef<number>(undefined);
  /** When the person made the click behind the next submit. */
  const clickedAt = useRef<number>(undefined);
  useLayoutEffect(() => {
    const press = (event: Event) => { pressedAt.current = event.timeStamp; };
    const drop = () => { pressedAt.current = undefined; };
    // A busy page stamps a click and its submit late; the pointer or key press before them is stamped when it was made.
    const click = (event: Event) => {
      clickedAt.current = pressedAt.current ?? event.timeStamp;
      pressedAt.current = undefined;
    };
    const listeners = [["pointerdown", press], ["keydown", press], ["pointercancel", drop], ["click", click]] as const;
    for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
    return () => { for (const [type, listener] of listeners) window.removeEventListener(type, listener, true); };
  }, []);
  useLayoutEffect(() => {
    if (!ready || (shownAt.current ?? Infinity) < Infinity) return;
    shownAt.current = Infinity;
    // The second frame comes after the first one with the ready button has been painted.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { shownAt.current = performance.now(); }); });
    return () => cancelAnimationFrame(frame);
  }, [ready]);
  return useCallback(() => {
    // Nothing is made after now, whatever clock an engine stamps its events with.
    const at = Math.min(clickedAt.current ?? Infinity, performance.now());
    clickedAt.current = undefined;
    return shownAt.current !== undefined && at < shownAt.current + delayMs;
  }, [delayMs]);
}
