import { useEffect, useRef, useState } from "react";
import { focusNextEntry, lockBox } from "./count-entry-focus";
import type { CountLinePages } from "./CountLinePager";

/** After this long without the next items the person is told, and offered Retry. */
export const SLOW_LOAD_MS = 5000;

export type NextWait = {
  /** The next items failed to load, take long, or the phone is offline. */
  slow: boolean;
  retry: () => void;
};

/**
 * Next (or Enter) in the last box on screen while more items are to load. The box that was left is read-only until
 * the focus has moved on, so the next number can never land on the previous item. The focus moves to the next box
 * when it arrives; the person gets the old box back by tapping it, and leaving it ends the wait too. Where the
 * phone won't move the focus by itself, the box stays read-only until the person taps another one.
 */
export function useNextWait({ status, shown, unfinished, offline, load }: {
  status: CountLinePages["status"];
  /** Items on screen. */
  shown: number;
  /** More lines may still come. */
  unfinished: boolean;
  offline: boolean;
  /** The next page, or again after a failed one. */
  load: () => void;
}) {
  const held = useRef<HTMLInputElement | null>(null);
  // A new number per wait, and per Retry, so the slow notice counts from there.
  const [turn, setTurn] = useState<number | null>(null);
  const [lateTurn, setLateTurn] = useState<number | null>(null);
  const count = useRef(0);

  /** True when the box is now held because the next one isn't here yet. */
  function next(from: HTMLInputElement) {
    if (held.current === from) return true;
    if (focusNextEntry(from) || !unfinished) return false;
    held.current = from;
    lockBox(from, true);
    setTurn(count.current += 1);
    if (status === "CanLoadMore") load();
    return true;
  }

  useEffect(() => {
    if (turn === null) return;
    const box = held.current;
    if (!box) return;
    const give = () => {
      if (held.current !== box) return;
      held.current = null;
      lockBox(box, false);
      setTurn(null);
    };
    const onFocusIn = (event: FocusEvent) => { if (event.target !== box) give(); };
    const onPointer = (event: Event) => { if (event.target === box) give(); };
    box.addEventListener("pointerdown", onPointer);
    box.addEventListener("click", onPointer);
    box.addEventListener("blur", give);
    document.addEventListener("focusin", onFocusIn);
    const late = window.setTimeout(() => setLateTurn(turn), SLOW_LOAD_MS);
    return () => {
      window.clearTimeout(late);
      box.removeEventListener("pointerdown", onPointer);
      box.removeEventListener("click", onPointer);
      box.removeEventListener("blur", give);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [turn]);

  // The page unmounting never leaves a box locked.
  useEffect(() => () => { if (held.current) lockBox(held.current, false); }, []);

  // The next items are here, or there are none: move on, ask for more, or close the keyboard.
  const latestLoad = useRef(load);
  useEffect(() => { latestLoad.current = load; });
  useEffect(() => {
    const box = held.current;
    if (!box) return;
    if (focusNextEntry(box)) return;
    if (status === "Exhausted") box.blur();
    else if (status === "CanLoadMore") latestLoad.current();
  }, [shown, status]);

  const wait: NextWait | null = turn === null ? null : {
    slow: offline || status === "Failed" || lateTurn === turn,
    retry: () => {
      setTurn(count.current += 1);
      load();
    },
  };
  return { wait, next };
}
