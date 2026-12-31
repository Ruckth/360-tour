// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { RecordSteps, around } from "@/components/admin/RecordSteps";
import { useSearchShortcut } from "@/components/admin/use-search-shortcut";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { firstName } from "@/lib/react/use-tab-title";
import { opensInPlace } from "@/platform/href";

vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
const press = (key: string, on: Element = document.body) => act(async () => { on.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent) === name)!;

const box: { current: HTMLInputElement | null } = { current: null };
const keepBox = (element: HTMLInputElement | null) => { box.current = element; };
function Search({ scanner = false }: { scanner?: boolean }) {
  useSearchShortcut(box, true, { scanner });
  return createElement("div", null, createElement("input", { ref: keepBox, id: "search" }), createElement("input", { id: "other" }));
}

it('puts the cursor in the search on "/", not while typing elsewhere or with a dialog open (376)', async () => {
  await act(async () => root.render(createElement(Search)));
  await act(async () => { await vi.dynamicImportSettled(); });
  const search = document.getElementById("search")!, other = document.getElementById("other")!;
  other.focus();
  await press("/", other);
  expect(document.activeElement).toBe(other);
  other.blur();
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  await press("/");
  expect(document.activeElement).not.toBe(search);
  dialog.remove();
  await press("/");
  expect(document.activeElement).toBe(search);
});

it('leaves a "/" inside a scanned barcode alone at the till (376)', async () => {
  vi.useFakeTimers();
  await act(async () => root.render(createElement(Search, { scanner: true })));
  await act(async () => { await vi.dynamicImportSettled(); });
  const search = document.getElementById("search")!;
  // A scanner's characters follow each other at once.
  for (const key of ["A", "/", "7"]) await press(key);
  await act(async () => { vi.advanceTimersByTime(200); });
  expect(document.activeElement).not.toBe(search);
  await act(async () => { await new Promise<void>((resolve) => { vi.useRealTimers(); setTimeout(resolve, 100); }); });
  await press("/");
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 100)); });
  expect(document.activeElement).toBe(search);
});

function Dirty({ dirty }: { dirty: boolean }) {
  useUnsavedGuard(dirty);
  return createElement("input", { id: "typed" });
}

it("asks about typed work before stepping, ignores the keys while typing, and is off at an end (378)", async () => {
  const next = vi.fn();
  await act(async () => root.render(createElement(ConfirmProvider, null,
    createElement(Dirty, { dirty: true }), createElement(RecordSteps, { what: "stay", onNext: next }))));
  expect(button("Previous stay").disabled).toBe(true);
  await press("]", document.getElementById("typed")!);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await press("]");
  await act(async () => button("Keep editing").click());
  expect(next).not.toHaveBeenCalled();
  await act(async () => button("Next stay").click());
  await act(async () => button("Discard").click());
  expect(next).toHaveBeenCalledOnce();
  expect(around(["a", "b", "c"], "a")).toEqual({ previous: undefined, next: "b" });
  expect(around(["a", "b", "c"], "gone")).toEqual({ previous: undefined, next: undefined });
});

it("leaves a modified press on a row link to the browser (469), and names a tab with a first name only (465)", () => {
  const open = vi.fn();
  const press = opensInPlace(open);
  const event = (extra: object) => ({ button: 0, defaultPrevented: false, preventDefault: vi.fn(), currentTarget: document.body, ...extra }) as never;
  press(event({ metaKey: true }));
  press(event({ ctrlKey: true }));
  press(event({ button: 1 }));
  expect(open).not.toHaveBeenCalled();
  press(event({}));
  expect(open).toHaveBeenCalledOnce();
  expect(firstName("Mali Sukjai")).toBe("Mali");
  expect(["Khun Mali Sukjai", "Mr. Smith", "Khun"].map(firstName)).toEqual(["Khun Mali", "Mr. Smith", "Khun"]);
  expect(firstName("+66812345678")).toBeNull();
  expect(firstName("guest@example.com")).toBeNull();
});
