// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useOpening } from "@/components/admin/customer-visit/load/use-opening";

/** Opening photos or health results goes on record: once for one look, and never lost for a card that comes later. */
let host: HTMLDivElement, root: Root;
const open = vi.fn<() => Promise<string>>();
function Card({ name }: { name: string }) {
  const { ready, failed, answer } = useOpening("Nicha today", open);
  return createElement("p", null, `${name}: ${failed ? "failed" : ready ? answer : "waiting"}`);
}
const draw = (...names: string[]) => act(async () => root.render(names.map((name) => createElement(Card, { key: name, name }))));
const shown = () => [...host.querySelectorAll("p")].map((item) => item.textContent);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  open.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { void act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("cards on screen together share one opening, and a new look is a new one", async () => {
  open.mockResolvedValueOnce("first look").mockResolvedValueOnce("second look");
  await draw("photos", "files");
  await draw("photos", "files", "compare");
  expect(shown()).toEqual(["photos: first look", "files: first look", "compare: first look"]);
  expect(open).toHaveBeenCalledTimes(1);
  await draw();
  await draw("photos");
  expect(shown()).toEqual(["photos: second look"]);
  expect(open).toHaveBeenCalledTimes(2);
});

it("a card that comes after a failed opening tries for itself, and the cards after it share that one", async () => {
  open.mockRejectedValueOnce(new Error("offline")).mockResolvedValue("opened");
  await draw("photos");
  expect(shown()).toEqual(["photos: failed"]);
  await draw("photos", "compare");
  expect(shown()).toEqual(["photos: failed", "compare: opened"]);
  // The one that failed leaves: the opening still belongs to the other.
  await draw("compare");
  await draw("compare", "files");
  expect(shown()).toEqual(["compare: opened", "files: opened"]);
  expect(open).toHaveBeenCalledTimes(2);
});
