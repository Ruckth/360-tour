import { vi } from "vitest";
import { act } from "./checkout-act";

/** Presses a HoldButton with the pointer for `ms` (fake timers), then lets go. */
export async function hold(button: HTMLElement, ms = 1000) {
  await act(async () => { button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await act(async () => { button.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1 })); });
}

/** Holds Space (or Enter) on a HoldButton for `ms`, with key repeats while it is down, then releases. */
export async function holdKey(button: HTMLElement, ms = 1000, key = " ") {
  const send = (type: string, repeat = false) => button.dispatchEvent(new KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true }));
  await act(async () => { send("keydown"); });
  for (let t = 0; t < ms; t += 100) await act(async () => { send("keydown", true); await vi.advanceTimersByTimeAsync(Math.min(100, ms - t)); });
  await act(async () => { send("keyup"); });
}
