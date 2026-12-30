// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lookAround } from "@/lib/tour/look-around";

let surface: HTMLDivElement;
let turned: { yaw: number; pitch: number }[];
let stop: () => void;
let frames: FrameRequestCallback[];
let now: number;

const total = () => turned.reduce((sum, step) => ({ yaw: sum.yaw + step.yaw, pitch: sum.pitch + step.pitch }), { yaw: 0, pitch: 0 });
function run(count: number, ms = 1000 / 60) {
  for (let i = 0; i < count; i++) {
    now += ms;
    for (const frame of frames.splice(0)) frame(now);
  }
}
const point = (type: string, x: number, y: number, init: PointerEventInit = {}) =>
  surface.firstElementChild!.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y, ...init }));

beforeEach(() => {
  now = 0;
  frames = [];
  turned = [];
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  surface = document.createElement("div");
  surface.innerHTML = "<div class='view'></div>";
  Object.defineProperty(surface, "clientHeight", { value: 844 });
  surface.setPointerCapture = vi.fn();
  document.body.append(surface);
  stop = lookAround(surface, ".view", (yaw, pitch) => { turned.push({ yaw, pitch }); });
});
afterEach(() => { stop(); surface.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each(["touch", "mouse"])("turns as far as the older viewer for the same %s drag: 7.2 swipes of 260 px go all the way round", (pointerType) => {
  point("pointerdown", 330, 420, { pointerType });
  for (let i = 1; i <= 10; i++) point("pointermove", 330 - 26 * i, 420, { pointerType });
  point("pointerup", 70, 420, { pointerType });
  run(120);
  expect(360 / total().yaw).toBeCloseTo(7.21, 1);
  expect(total().pitch).toBeCloseTo(0, 5);
  expect(frames).toHaveLength(0);
});

it("a small move turns a little, over several pictures, and never past its end", () => {
  point("pointerdown", 100, 100);
  point("pointermove", 98, 103);
  run(120);
  const step = 162 / 844;
  expect(total().yaw).toBeCloseTo(2 * step, 5);
  expect(total().pitch).toBeCloseTo(3 * step, 5);
  expect(turned.length).toBeGreaterThan(5);
  expect(Math.max(...turned.map((t) => t.yaw))).toBeLessThan(0.05);
  expect(turned.every((t) => t.yaw >= 0 && t.pitch >= 0)).toBe(true);
});

it("a slow phone turns just as far", () => {
  point("pointerdown", 330, 420);
  point("pointermove", 70, 420);
  run(40, 100);
  expect(total().yaw).toBeCloseTo(260 * 162 / 844, 4);
});

it("leaves arrows, other buttons and a second finger alone, and stops when told", () => {
  surface.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true, clientX: 0, clientY: 0 }));
  point("pointermove", 50, 50);
  point("pointerdown", 0, 0, { pointerType: "mouse", button: 2 });
  point("pointermove", 50, 50);
  point("pointerdown", 0, 0, { pointerId: 2, isPrimary: false });
  point("pointermove", 50, 50, { pointerId: 2 });
  run(10);
  expect(turned).toEqual([]);
  point("pointerdown", 0, 0);
  point("pointermove", 50, 0);
  point("pointercancel", 50, 0);
  point("pointermove", 200, 0);
  run(120);
  expect(total().yaw).toBeCloseTo(-50 * 162 / 844, 4);
  stop();
  point("pointerdown", 0, 0);
  point("pointermove", 50, 0);
  expect(frames).toHaveLength(0);
});
