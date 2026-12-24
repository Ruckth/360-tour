import { useCallback, useState, type RefObject } from "react";

/**
 * Where a popup opened from a trigger mounts: inside the dialog or sheet the trigger sits in, or the body
 * (`container` null) when it sits in none. A modal dialog traps focus in its content and sets
 * `pointer-events: none` on <body>, so a menu portaled to <body> from inside it opens but takes no taps.
 * Put `ref` on the trigger and pass `container ?? undefined` to the popup's Portal.
 */
export function useDialogContainer<T extends HTMLElement = HTMLElement>(triggerRef?: RefObject<T | null>) {
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const ref = useCallback((node: T | null) => {
    if (triggerRef) triggerRef.current = node;
    setContainer(node?.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]') ?? null);
  }, [triggerRef]);
  return { container, ref };
}
