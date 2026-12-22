import { useEffect, useRef } from "react";

/** How far below the screen the end of a list may be when its next page is asked for: about 12 rows on a phone. */
const AHEAD_PX = 1000;
/** Pages in a row that add nothing to see (a filter hides their rows) before loading waits for a tap. */
const EMPTY_PAGES = 4;

/**
 * Loads the next page of a list before the person reaches its end. Put the returned ref on the element holding the
 * "Load more" button, which stays the way to go on where the browser can't watch the scroll. Rows only ever arrive
 * below what is on screen, so nothing moves under the person's thumb.
 */
export function useLoadAhead({ ready, loaded, rows, load }: {
  /** More can be loaded now. */
  ready: boolean;
  /** Rows the server sent so far. */
  loaded: number;
  /** Rows the person sees. */
  rows: number;
  load: () => void;
}) {
  const target = useRef<HTMLDivElement>(null);
  const latest = useRef(load);
  useEffect(() => { latest.current = load; });
  const last = useRef({ rows: -1, empty: 0 });
  // A new watch per page: one that is still near the screen after a short page has to be told so again.
  useEffect(() => {
    const node = target.current;
    if (!ready || !node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      const empty = rows > last.current.rows ? 0 : last.current.empty + 1;
      if (empty > EMPTY_PAGES) return;
      last.current = { rows, empty };
      latest.current();
    }, { rootMargin: `0px 0px ${AHEAD_PX}px 0px` });
    observer.observe(node);
    return () => observer.disconnect();
  }, [ready, loaded, rows]);
  return target;
}
