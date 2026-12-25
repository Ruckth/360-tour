import { useLayoutEffect, useState, type CSSProperties } from "react";

/** A card at the foot of the screen is about this tall, with room to spare. */
const NOTICE = 72;
// The step card's foot too, and the note being written: a notice never covers either.
const BARS = "[data-slot=sticky-action-bar], [data-step-foot], [data-step-card] textarea, form div:has(> button[type=submit])";

/**
 * Where the page's notice stands while it shows: above whatever row of buttons is at the foot of the
 * screen just now, so it never covers one. Followed while the page scrolls or changes under it.
 */
export function useAboveBars(showing: boolean): CSSProperties | undefined {
  const [bottom, setBottom] = useState<number>();
  useLayoutEffect(() => {
    if (!showing) return;
    function place() {
      const height = window.innerHeight;
      const rows = [...document.querySelectorAll<HTMLElement>(BARS)].map((row) => row.getBoundingClientRect())
        .filter((row) => row.height > 0 && row.top < height).sort((a, b) => b.bottom - a.bottom);
      const start = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--admin-tab-bar")) || 0;
      // From the foot upwards: a row the card would lie on lifts it over that row.
      let at = start + 16;
      for (const row of rows) if (row.bottom > height - at - NOTICE && row.top < height - at) at = height - row.top + 8;
      setBottom(Math.min(at, height - NOTICE));
    }
    place();
    const watch = new ResizeObserver(place);
    watch.observe(document.body);
    const changes = new MutationObserver(place);
    changes.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      watch.disconnect();
      changes.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [showing]);
  return showing && bottom !== undefined ? { bottom } : undefined;
}
