import { useRef, type KeyboardEvent, type PointerEvent } from "react";

/** A mouse only passing over a link asks nothing. */
const REST_MS = 80;

/**
 * For a link: runs `ask` as it is pressed, a moment before the page changes, or already while a mouse rests on it.
 * `ask` may run for a link that isn't followed in the end, so it only asks for what may be read without a trace.
 */
export function useAskEarly(ask: () => void) {
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  return {
    onPointerEnter: (event: PointerEvent) => { if (event.pointerType === "mouse") rest.current = setTimeout(ask, REST_MS); },
    onPointerLeave: () => clearTimeout(rest.current),
    onPointerDown: (event: PointerEvent) => { if (event.button === 0) ask(); },
    onKeyDown: (event: KeyboardEvent) => { if (event.key === "Enter") ask(); },
  };
}
