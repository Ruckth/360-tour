// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Toast, type ToastState } from "@/components/ui/toast";

it("plays its entrance again for each new message, only while motion is allowed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const show = (current: ToastState | null) => act(async () => root.render(createElement(Toast, { current })));
  const card = () => document.querySelector<HTMLElement>('[data-testid="toast"] > div');
  await show(null);
  expect(card()).toBeNull();
  await show({ id: 1, message: "Paused Songkran week." });
  const first = card()!;
  expect(first.textContent).toBe("Paused Songkran week.");
  expect(first.className).toContain("motion-safe:animate-[toast-in_");
  // A new element, so the CSS animation starts over.
  await show({ id: 2, message: "Resumed Songkran week." });
  expect(card()).not.toBe(first);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("does not load Motion: every page with a toast would pay for it, Checkout included", () => {
  expect(readFileSync("src/components/ui/toast.tsx", "utf8")).not.toMatch(/from "(?:motion|@\/components\/ui\/(?:lazy-motion|expandable))/);
});
