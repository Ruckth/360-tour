import { useCallback, useEffect, useRef } from "react";
import { linesWithoutReason } from "./count-bulk-reasons";
import type { CountReviewLine } from "./count-review";

/**
 * Goes to the next changed line still without a reason: the one after the line it went to last, then round to the top.
 * Pages are loaded until one turns up, so the lead never scrolls a long review looking for it.
 */
export function useNextMissingReason({ lines, complete, canLoad, load }: {
  /** Changed lines loaded so far, in the order they are shown. */
  lines: CountReviewLine[];
  /** Every changed line is loaded. */
  complete: boolean;
  canLoad: boolean;
  load: () => void;
}) {
  const last = useRef<string | null>(null);
  const seeking = useRef(false);
  const latest = useRef({ lines, complete, canLoad, load });
  useEffect(() => { latest.current = { lines, complete, canLoad, load }; });

  const seek = useCallback(() => {
    if (!seeking.current) return;
    const now = latest.current;
    const missing = linesWithoutReason(now.lines, now.complete)
      // Whether a lot line needs one shows only with every line here, as its item's other lots may net it to zero.
      .filter((line) => now.complete || !(line.lotId || line.foundLot));
    const from = now.lines.findIndex((line) => line._id === last.current);
    const next = missing.find((line) => now.lines.indexOf(line) > from) ?? (now.complete ? missing[0] : undefined);
    if (next) {
      seeking.current = false;
      last.current = next._id;
      const row = document.querySelector<HTMLElement>(`[data-line-id="${next._id}"]`);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "center" });
    } else if (now.canLoad) {
      now.load();
    } else if (now.complete) {
      seeking.current = false;
    }
  }, []);

  useEffect(seek, [seek, lines.length, canLoad, complete]);

  return useCallback(() => {
    seeking.current = true;
    seek();
  }, [seek]);
}
