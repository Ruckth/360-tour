/** Runs once the browser has nothing better to do, or after four seconds. Answers how to call it off. */
export function whenIdle(run: () => void) {
  if (typeof requestIdleCallback === "function") {
    const idle = requestIdleCallback(run, { timeout: 4000 });
    return () => cancelIdleCallback(idle);
  }
  const timer = setTimeout(run, 1500);
  return () => clearTimeout(timer);
}
