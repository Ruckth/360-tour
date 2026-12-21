// Browser side of a fixture `?scenario=`: opens the page straight on a state (a menu open, a dialog
// showing, text typed) by acting on the real components the way a person would. Nothing here is
// imported by the app.

/** The first element `find` returns, polled each frame until `timeout` ms. */
export async function waitFor<T extends Element>(find: () => T | null | undefined, timeout = 8000): Promise<T> {
  const started = performance.now();
  for (;;) {
    const found = find();
    if (found) return found;
    if (performance.now() - started > timeout) throw new Error("Scenario element never appeared");
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

export const bySelector = <T extends Element = HTMLElement>(selector: string) => () => document.querySelector<T>(selector);

/** An element with this role whose text starts with `text`. */
export const byRole = (role: string, text: string) => () =>
  [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find((element) => element.textContent?.trim().startsWith(text)) ?? null;

/**
 * A press as a mouse (or a finger) makes it: pointer and mouse down/up, then click. Menu submenus
 * open on hover for a mouse and ignore its clicks, so press those as a touch.
 */
export function press(element: Element, pointerType: "mouse" | "touch" = "mouse") {
  const init = { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1, pointerId: 1, pointerType, isPrimary: true };
  element.dispatchEvent(new PointerEvent("pointerdown", init));
  element.dispatchEvent(new MouseEvent("mousedown", init));
  element.dispatchEvent(new PointerEvent("pointerup", { ...init, buttons: 0 }));
  element.dispatchEvent(new MouseEvent("mouseup", { ...init, buttons: 0 }));
  element.dispatchEvent(new MouseEvent("click", { ...init, buttons: 0 }));
}

/** A key press on the focused element (menus open and move with these). */
export function key(element: Element, name: string) {
  element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, composed: true }));
  element.dispatchEvent(new KeyboardEvent("keyup", { key: name, bubbles: true, cancelable: true, composed: true }));
}

/** Types into a React-controlled field as the browser would report it. */
export function typeText(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  field.focus();
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  setter?.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Runs the steps in order once the page has rendered; marks `data-scenario-ready` when done. */
export function playScenario(steps: (() => Promise<unknown>)[]) {
  void (async () => {
    for (const step of steps) await step();
    document.body.dataset.scenarioReady = "";
  })().catch((error: unknown) => {
    document.body.dataset.scenarioError = String(error);
  });
}
