// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useAwake } from "@/components/display/use-awake";
import { buildAdminHead } from "@/start-app/admin/admin-route";
import manifest from "../../public/admin.webmanifest?raw";

it("keeps the screen on while paired and in front, asks again on coming back, and lets go after", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const release = vi.fn(async () => {});
  const request = vi.fn(async () => ({ release }));
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  let seen = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => seen });
  const Display = ({ paired }: { paired: boolean }) => { useAwake(paired); return null; };
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(Display, { paired: false })));
  expect(request).not.toHaveBeenCalled();
  await act(async () => root.render(createElement(Display, { paired: true })));
  expect(request).toHaveBeenCalledTimes(1);
  const turn = (state: string) => act(async () => { seen = state; document.dispatchEvent(new Event("visibilitychange")); });
  await turn("hidden");
  expect(request).toHaveBeenCalledTimes(1);
  await turn("visible");
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
  expect(release).toHaveBeenCalled();
});

it("offers to install the staff pages, and only them", () => {
  expect(buildAdminHead().links).toContainEqual({ rel: "manifest", href: "/admin.webmanifest" });
  expect(JSON.parse(manifest)).toMatchObject({ start_url: "/admin", scope: "/admin", display: "standalone" });
});
