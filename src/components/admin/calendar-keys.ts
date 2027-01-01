import { useEffect, useRef } from "react";
import type { useToast } from "@/components/ui/toast";
import { shortcutKey } from "@/lib/keyboard";

/** Said in the ⋯ menu of both calendars. */
export const CALENDAR_KEYS = "On a keyboard: N starts a new one, arrows go from place to place, Enter takes it, Esc puts it down, Z undoes.";

/** What one key does. `false`: nothing here, so the key keeps what it does in the browser. */
type Act = (event: KeyboardEvent) => void | false;
/** A letter by where it is on the keyboard when another alphabet is on, as Thai is at the desk. */
const keyOf = ({ key, code }: KeyboardEvent) => /^[a-z]$/i.test(key) ? key.toLowerCase() : /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : key;

/**
 * Single keys on a calendar, for massages and for villas. Never while somebody types, with Shift, Ctrl, Cmd or Alt, or
 * while a window, a list or a menu is open above. A key that is kept down counts once, but for the arrows.
 */
export function useKeys(keys: Readonly<Record<string, Act | undefined>>) {
  const latest = useRef(keys);
  useEffect(() => { latest.current = keys; });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const { metaKey, ctrlKey, altKey, defaultPrevented } = event, key = keyOf(event), target = event.target instanceof HTMLElement ? event.target : null;
      if (event.shiftKey || event.repeat && !key.startsWith("Arrow") || !shortcutKey({ key, target, metaKey, ctrlKey, altKey, defaultPrevented }, Object.keys(latest.current))) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      const act = latest.current[key];
      if (act && act(event) !== false) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/** N starts a new booking, Z presses Undo on the message while it is there. What is in the hand has its own (in-hand/Frame). */
export function useCalendarKeys(onNew: (() => void) | undefined, { current, busy, error, run }: Pick<ReturnType<typeof useToast>, "current" | "busy" | "error" | "run">) {
  useKeys({ n: onNew, z: current?.action?.label === "Undo" && !busy && !error ? () => void run() : undefined });
}
