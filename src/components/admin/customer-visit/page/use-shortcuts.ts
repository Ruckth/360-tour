import { useEffect, useRef } from "react";
import { isLocked } from "../locked";

/** Typing, a form being saved, or a sheet or dialog on top: a letter is not a shortcut then. */
const busy = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select, [role=combobox], [role=textbox]"))
  || isLocked() || document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;

/** Keys closer together than this come from a scanner, not from fingers. */
const SERIES = 60;

/**
 * Single letters for the page's quick actions. Never with Ctrl, ⌘ or Alt, and no letter writes anything.
 * A scanner types a whole code and Enter at once: none of it does anything here, Enter included.
 */
export function useShortcuts(actions: Record<string, () => void>) {
  const current = useRef(actions);
  useEffect(() => { current.current = actions; });
  useEffect(() => {
    let last = -SERIES;
    /** Characters in a row, each right after the one before. */
    let typed = 0;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Shift") return;
      // Only right after another character: Escape or Tab just before is not a code.
      const series = typed > 0 && event.timeStamp - last < SERIES;
      last = event.timeStamp;
      if (series) {
        clearTimeout(waiting);
        // A code's closing Enter, before the focused button hears it. Two quick keys are still fingers.
        if (event.key === "Enter" && typed >= 3 && !busy(event.target)) event.preventDefault();
        typed = event.key.length === 1 ? typed + 1 : 0;
        return;
      }
      typed = event.key.length === 1 ? 1 : 0;
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || busy(event.target)) return;
      const action = current.current[event.key.toLowerCase()];
      if (!action) return;
      event.preventDefault();
      // A moment, in case this was the first letter of a series.
      waiting = setTimeout(action, SERIES);
    }
    window.addEventListener("keydown", onKey, true);
    return () => { clearTimeout(waiting); window.removeEventListener("keydown", onKey, true); };
  }, []);
}

/** Ctrl or ⌘ Z presses the notice's Undo, when nobody is typing. */
export function useUndoKey(undo: (() => unknown) | undefined) {
  const current = useRef(undo);
  useEffect(() => { current.current = undo; });
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "z" || !(event.metaKey || event.ctrlKey) || event.shiftKey || !current.current || busy(event.target)) return;
      event.preventDefault();
      void current.current();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
