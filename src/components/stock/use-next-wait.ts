import { useEffect, useRef, useState } from "react";
import { focusNextEntry, lockBox, nextEntry, typesInBox } from "./count-entry-focus";
import type { CountLinePages } from "./CountLinePager";

/** After this long without the next items the person is told. */
export const SLOW_LOAD_MS = 5000;

export type NextWait = {
  /** The next items failed to load, take long, or the phone is offline. */
  slow: boolean;
};

/** The locked box: Next was asked from it and it still has the focus. `stays`: the focus won't move by itself. */
type Hold = { box: HTMLInputElement; stays: boolean; stop: () => void };

/**
 * Next (or Enter) in the last box on screen while more items are to load. That box still has the focus, the one moment
 * a number can land on the previous item by accident, so it is read-only until the focus leaves it or the person taps
 * it. The focus moves to the next box when it arrives, unless a key was pressed meanwhile: then the next tap is the
 * person's. Going back to a box that was left is deliberate, so it is a normal box again. A failed page has its own
 * Retry under the list (CountLinePager).
 */
export function useNextWait({ status, shown, unfinished, offline, load }: {
  status: CountLinePages["status"];
  /** Items on screen. */
  shown: number;
  /** More lines may still come. */
  unfinished: boolean;
  offline: boolean;
  load: () => void;
}) {
  const held = useRef<Hold | null>(null);
  // Set from Next until the lines are here. `holding`: the focus is still in the box that was left.
  const [asked, setAsked] = useState<{ turn: number; holding: boolean } | null>(null);
  const [lateTurn, setLateTurn] = useState<number | null>(null);
  const turns = useRef(0);

  /** Gives the box back. */
  function release() {
    if (!held.current) return;
    held.current.stop();
    held.current = null;
    setAsked((current) => current && { ...current, holding: false });
  }

  /** True when the box is now held because the next one isn't here yet. */
  function next(from: HTMLInputElement) {
    // Moving on blurs a locked box, which gives it back.
    if (focusNextEntry(from)) return false;
    if (held.current?.box === from) return true;
    if (!unfinished) return false;
    release();
    lockBox(from, true);
    const hold: Hold = { box: from, stays: false, stop: () => {} };
    const onKey = (event: KeyboardEvent) => { if (typesInBox(event)) hold.stays = true; };
    // Switching apps or locking the phone isn't leaving the box: the browser puts the focus back by itself.
    const onBlur = () => { if (document.hasFocus()) release(); };
    const onFocusIn = (event: FocusEvent) => { if (event.target !== from) release(); };
    from.addEventListener("click", release);
    from.addEventListener("keydown", onKey);
    from.addEventListener("blur", onBlur);
    document.addEventListener("focusin", onFocusIn);
    hold.stop = () => {
      lockBox(from, false);
      from.removeEventListener("click", release);
      from.removeEventListener("keydown", onKey);
      from.removeEventListener("blur", onBlur);
      document.removeEventListener("focusin", onFocusIn);
    };
    held.current = hold;
    setAsked({ turn: turns.current += 1, holding: true });
    if (status === "CanLoadMore") load();
    return true;
  }

  const turn = asked?.turn;
  useEffect(() => {
    if (turn === undefined) return;
    const late = window.setTimeout(() => setLateTurn(turn), SLOW_LOAD_MS);
    return () => window.clearTimeout(late);
  }, [turn]);

  useEffect(() => () => held.current?.stop(), []);

  // The next items are here, or there are none: move on once, ask for more, or close the keyboard.
  const latest = useRef({ load, release });
  useEffect(() => { latest.current = { load, release }; });
  useEffect(() => {
    // The line left the sheet meanwhile (another counter has it now): there is nothing to go on from.
    if (held.current && (!held.current.box.isConnected || held.current.box.disabled)) latest.current.release();
    const hold = held.current;
    const arrived = hold ? nextEntry(hold.box) !== null || status === "Exhausted" : status === "CanLoadMore" || status === "Exhausted";
    if (!arrived) {
      if (hold && status === "CanLoadMore") latest.current.load();
      return;
    }
    setAsked(null);
    if (!hold || hold.stays) return;
    hold.stays = true;
    if (!focusNextEntry(hold.box)) hold.box.blur();
    // Behind another app no blur may be heard. Where the phone won't move the focus, the box stays locked under it.
    if (document.activeElement !== hold.box) latest.current.release();
  }, [shown, status]);

  const slow = offline || status === "Failed" || (asked !== null && lateTurn === asked.turn);
  return {
    next,
    /** Gives the box back at once: the person has gone to another item (a scan). */
    cancel: release,
    /** Lines Next asked for are still to come. */
    loading: asked ? { slow } : null,
    /** The box in focus waits for them. */
    wait: asked?.holding ? { slow } : null,
  };
}
