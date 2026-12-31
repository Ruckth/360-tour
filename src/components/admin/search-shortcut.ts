import type { RefObject } from "react";
import { isTypingTarget } from "@/lib/keyboard";

/** A scanner's characters follow each other within this; a person's "/" stands alone. */
const BURST_MS = 60;

/** The "/" key of one search box. Returns how to stop listening. */
export function listenForSlash(box: RefObject<HTMLInputElement | null>, scanner: boolean) {
  let before = -Infinity;
  let waiting: number | undefined;
  function onKeyDown(event: KeyboardEvent) {
    const burst = event.timeStamp - before < BURST_MS;
    before = event.timeStamp;
    window.clearTimeout(waiting);
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
    if (isTypingTarget(event.target as HTMLElement | null) || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
    if (scanner && burst) return;
    event.preventDefault();
    if (scanner) waiting = window.setTimeout(() => box.current?.focus(), BURST_MS);
    else box.current?.focus();
  }
  window.addEventListener("keydown", onKeyDown);
  return () => {
    window.clearTimeout(waiting);
    window.removeEventListener("keydown", onKeyDown);
  };
}
