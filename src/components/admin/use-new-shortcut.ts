import { useEffect } from "react";
import { shortcutKey } from "@/lib/keyboard";

/**
 * N opens the calendar's New booking or New appointment form on a keyboard, unless someone is
 * typing or a dialog, popover or menu already owns the keyboard.
 */
export function useNewShortcut(onNew: () => void, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (event.shiftKey || !shortcutKey({ key: event.key, target, metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, defaultPrevented: event.defaultPrevented }, ["n", "N"])) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      event.preventDefault();
      onNew();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, onNew]);
}
