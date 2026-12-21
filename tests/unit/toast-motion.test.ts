// @vitest-environment happy-dom
import { MotionGlobalConfig } from "motion/react";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Toast, type ToastState } from "@/components/ui/toast";

// Motion's animation features load in their own chunk; hold them back until a test lets them in.
const gate = vi.hoisted(() => {
  let open = () => {};
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open: () => open() };
});
vi.mock("@/components/ui/motion-features", async () => {
  await gate.promise;
  return { default: (await vi.importActual<typeof import("motion/react")>("motion/react")).domAnimation };
});
const loadFeatures = () => act(async () => {
  gate.open();
  await import("@/components/ui/motion-features");
  await new Promise((resolve) => setTimeout(resolve, 0));
});

// Motion reads prefers-reduced-motion once and then follows its change event.
const reducedMotion = { matches: false, onChange: () => {} };
const setReducedMotion = (matches: boolean) => {
  reducedMotion.matches = matches;
  reducedMotion.onChange();
};

let root: Root;
const show = (current: ToastState | null) => act(async () => root.render(createElement(Toast, { current })));
const card = () => document.querySelector<HTMLElement>('[data-testid="toast"] > div')!;
// Motion writes a hidden start as 0.001, not 0.
const opacity = (element: HTMLElement) => Number(element.style.opacity || 1);
const lifted = (element: HTMLElement) => /translateY\((?!0px\))/.test(element.style.transform);

const animate = Element.prototype.animate;
beforeAll(() => {
  // dom-setup finishes every animation at once; here the first frame is what's checked.
  MotionGlobalConfig.skipAnimations = false;
  // happy-dom rejects `finished` when Motion cancels an animation on unmount; nothing here awaits it.
  Element.prototype.animate = function (...args) {
    const animation = animate.apply(this, args);
    animation.finished.catch(() => {});
    return animation;
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (media: string) => ({
    get matches() { return media.includes("reduced-motion") && reducedMotion.matches; },
    media,
    addEventListener: (_: string, listener: () => void) => { if (media.includes("reduced-motion")) reducedMotion.onChange = listener; },
    removeEventListener: () => {},
  }));
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = true;
  Element.prototype.animate = animate;
  vi.unstubAllGlobals();
});
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  setReducedMotion(false);
});

it("shows a message fully at once before Motion's features arrive", async () => {
  await show(null);
  await show({ id: 1, message: "Paused Songkran week." });
  expect(card().textContent).toBe("Paused Songkran week.");
  expect(opacity(card())).toBe(1);
  expect(lifted(card())).toBe(false);
});

it("slides each new message up and fades it in once the features have loaded", async () => {
  await show(null);
  await loadFeatures();
  await show({ id: 1, message: "Paused Songkran week." });
  expect(opacity(card())).toBeLessThan(1);
  expect(lifted(card())).toBe(true);
});

it("shows a message at once, without moving, under reduced motion", async () => {
  setReducedMotion(true);
  await show(null);
  await loadFeatures();
  await show({ id: 1, message: "Paused Songkran week." });
  expect(card().textContent).toBe("Paused Songkran week.");
  expect(opacity(card())).toBe(1);
  expect(lifted(card())).toBe(false);
});
