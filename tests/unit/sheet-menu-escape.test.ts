// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoreMenu } from "@/components/ui/more-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";

let host: HTMLDivElement, root: Root;
const closed = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  closed.mockClear();
});
afterEach(() => { void act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 50)); });
const escape = async () => {
  await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  await settle();
};

describe("Escape in a side panel with a menu open", () => {
  it("closes only the menu; a second one closes the panel", async () => {
    const menu = createElement(MoreMenu, { items: [{ label: "Copy", onSelect: () => {} }] });
    const content = createElement(SheetContent, { "aria-describedby": undefined }, createElement(SheetTitle, null, "Panel"), createElement("div", null, menu as ReactNode));
    void act(() => root.render(createElement(Sheet, { open: true, onOpenChange: (open: boolean) => { if (!open) closed(); } }, content)));
    await settle();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click());
    await settle();
    expect(document.querySelector('[role="menu"]')).toBeTruthy();
    await escape();
    expect(closed).not.toHaveBeenCalled();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await escape();
    expect(closed).toHaveBeenCalled();
  });
});
