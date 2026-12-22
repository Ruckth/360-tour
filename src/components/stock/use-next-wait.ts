import { useEffect, useRef, useState } from "react";
import { focusNextEntry, lockUntilTapped, nextEntry, typesInBox } from "./count-entry-focus";
import type { CountLinePages } from "./CountLinePager";

/** After this long without the next items the person is told. */
export const SLOW_LOAD_MS = 5000;

export type NextWait = {
  /** The next items failed to load, take long, or the phone is offline. */
  slow: boolean;
};

/** The box Next was asked from, while the focus may still move on from it by itself. */
type Hold = { box: HTMLInputElement; keyed: boolean; stop: () => void };

/**
 * Next (or Enter) in the last box on screen while more items are to load. The box that was left is read-only until
 * the person taps it, so the next number can never land on the previous item. The focus moves to the next box when it
 * arrives, unless the person has gone elsewhere or pressed a key meanwhile: then the next tap is theirs. A failed
 * page has its own Retry under the list (CountLinePager).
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

  /** The focus won't move by itself from here on. The box stays read-only. */
  function release() {
    if (!held.current) return;
    held.current.stop();
    held.current = null;
    setAsked((current) => current && { ...current, holding: false });
  }

  /** True when the box is now held because the next one isn't here yet. */
  function next(from: HTMLInputElement) {
    if (held.current?.box === from) return true;
    if (focusNextEntry(from) || !unfinished) return false;
    release();
    lockUntilTapped(from);
    const hold: Hold = { box: from, keyed: false, stop: () => {} };
    const onKey = (event: KeyboardEvent) => { if (typesInBox(event)) hold.keyed = true; };
    // Leaving the app keeps the box the active one: that isn't leaving the box.
    const onBlur = () => { if (document.activeElement !== from) release(); };
    const onFocusIn = (event: FocusEvent) => { if (event.target !== from) release(); };
    from.addEventListener("click", release);
    from.addEventListener("keydown", onKey);
    from.addEventListener("blur", onBlur);
    document.addEventListener("focusin", onFocusIn);
    hold.stop = () => {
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

  // The next items are here, or there are none: move on, ask for more, or close the keyboard.
  const latest = useRef({ load, release });
  useEffect(() => { latest.current = { load, release }; });
  useEffect(() => {
    let hold = held.current;
    // The line left the sheet meanwhile (another counter has it now): there is nothing to go on from.
    if (hold && (!hold.box.isConnected || hold.box.disabled)) {
      latest.current.release();
      hold = null;
    }
    const arrived = hold ? nextEntry(hold.box) !== null || status === "Exhausted" : status === "CanLoadMore" || status === "Exhausted";
    if (!arrived) {
      if (hold && status === "CanLoadMore") latest.current.load();
      return;
    }
    latest.current.release();
    setAsked(null);
    if (hold && !hold.keyed && !focusNextEntry(hold.box)) hold.box.blur();
  }, [shown, status]);

  const slow = offline || status === "Failed" || (asked !== null && lateTurn === asked.turn);
  return {
    next,
    /** Lines Next asked for are still to come. */
    loading: asked ? { slow } : null,
    /** The box in focus waits for them. */
    wait: asked?.holding ? { slow } : null,
  };
}
