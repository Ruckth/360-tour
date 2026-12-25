import { useEffect } from "react";

/**
 * A step body that saves and goes away takes the keyboard with it. When that leaves nothing focused, the
 * focus goes to the step that is open now (the last one when none is).
 */
export function useFocusNextStep() {
  useEffect(() => () => {
    // After a closing dialog has given up the focus.
    setTimeout(() => {
      if (document.activeElement !== document.body) return;
      const steps = document.querySelector('[aria-label="Steps"]');
      (steps?.querySelector<HTMLElement>('[aria-current="step"]') ?? steps?.querySelector<HTMLElement>("li:last-child button"))?.focus({ preventScroll: true });
    }, 100);
  }, []);
}
