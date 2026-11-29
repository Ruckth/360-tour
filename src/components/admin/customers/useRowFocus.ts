"use client";

import { useEffect, useRef, type RefObject } from "react";

/** How long a row that should come back (after Undo) may take to appear before focus settles on the heading. */
const SHOW_WAIT_MS = 1500;

/**
 * Keeps keyboard focus on a list as rows come and go with live data:
 * - `leave(id)`: the row is about to go (unlinked, resolved). Once it has, focus the row that took
 *   its place, or the heading when none is left. A row that isn't on screen sends focus to the heading.
 * - `show(id)`: the row should come back (Undo). Focus it once it appears; if it isn't on screen
 *   (another page, not loaded) within a moment, focus the heading instead.
 * - `cancel()`: the write failed; leave focus where it is.
 */
export function useRowFocus<Id extends string>(ids: readonly Id[], heading: RefObject<HTMLElement | null>) {
  const rows = useRef(new Map<Id, HTMLElement>());
  const target = useRef<{ leave: Id; index: number } | { show: Id } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The ids on screen, for handlers (leave runs from a click, after this render committed).
  const latest = useRef(ids);
  useEffect(() => { latest.current = ids; });

  useEffect(() => {
    const want = target.current;
    if (!want) return;
    if ("show" in want) {
      const row = rows.current.get(want.show);
      if (!row) return;
      target.current = null;
      clearTimeout(timer.current);
      row.focus();
      return;
    }
    if (ids.includes(want.leave)) return;
    target.current = null;
    const next = ids[Math.min(want.index, ids.length - 1)];
    const row = next ? rows.current.get(next) : undefined;
    if (row) row.focus();
    else heading.current?.focus();
  });
  useEffect(() => () => clearTimeout(timer.current), []);

  return {
    rowRef: (id: Id) => (node: HTMLElement | null) => { if (node) rows.current.set(id, node); else rows.current.delete(id); },
    leave(id: Id) {
      clearTimeout(timer.current);
      const index = latest.current.indexOf(id);
      if (index < 0) { target.current = null; heading.current?.focus(); return; }
      target.current = { leave: id, index };
    },
    show(id: Id) {
      clearTimeout(timer.current);
      const row = rows.current.get(id);
      if (row) { target.current = null; row.focus(); return; }
      target.current = { show: id };
      timer.current = setTimeout(() => {
        if (target.current && "show" in target.current && target.current.show === id) {
          target.current = null;
          heading.current?.focus();
        }
      }, SHOW_WAIT_MS);
    },
    cancel() { clearTimeout(timer.current); target.current = null; },
  };
}
