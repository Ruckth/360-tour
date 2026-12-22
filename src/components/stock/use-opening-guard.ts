import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * For a sheet that can post as it stands: the second tap of a double tap on the button that opened it must not post.
 * Ask on submit; `true` (ignore it) for `delayMs` from when `ready` FIRST became true, however late the data arrived.
 */
export function useOpeningGuard(ready: boolean, delayMs = 700): () => boolean {
  const readyAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (ready) readyAt.current ??= performance.now();
  }, [ready]);
  return useCallback(() => readyAt.current !== null && performance.now() - readyAt.current < delayMs, [delayMs]);
}
