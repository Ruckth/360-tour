// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { lazySheet, type LazySheet } from "@/components/admin/lazy-sheet";
import { SheetTitle } from "@/components/ui/sheet";
import { commerceIntl } from "../support/commerce-intl";

type Props = { onClose: () => void };

function Loaded({ onClose }: Props) {
  const sheet = {
    open: true, onClose, header: createElement(SheetTitle, null, "Loaded sheet"),
    children: createElement("input", { "aria-label": "First box" }),
  };
  return createElement(EditorSheet, sheet);
}

/** A module load the test resolves or fails by hand. */
function deferredSheet() {
  const attempts: { resolve: () => void; reject: () => void }[] = [];
  const load = vi.fn(() => new Promise<typeof Loaded>((resolve, reject) => {
    attempts.push({ resolve: () => resolve(Loaded), reject: () => reject(new Error("offline")) });
  }));
  return { sheet: lazySheet<Props>(load), load, attempts };
}

describe("lazy sheets", () => {
  let root: Root;
  let host: HTMLDivElement;
  const closed = vi.fn();

  function Page({ Sheet }: { Sheet: LazySheet<Props> }) {
    const [open, setOpen] = useState(false);
    return createElement("div", null,
      createElement("button", { type: "button", id: "opener", onClick: () => setOpen(true) }, "Open"),
      open ? createElement(Sheet, { onClose: () => { closed(); setOpen(false); } }) : null);
  }

  const text = () => document.querySelector('[role="dialog"]')?.textContent ?? null;
  const press = async (label: string) => act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label || button.getAttribute("aria-label") === label)!.click();
  });
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  const open = async (Sheet: LazySheet<Props>) => {
    await act(async () => root.render(commerceIntl(createElement(Page, { Sheet }))));
    const opener = document.getElementById("opener")!;
    opener.focus();
    await act(async () => opener.click());
    return opener;
  };

  beforeEach(() => {
    closed.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("shows a sheet frame at once, then the sheet, without closing anything", async () => {
    const { sheet, attempts } = deferredSheet();
    await open(sheet);
    expect(text()).toContain("Opening…");
    await act(async () => attempts[0].resolve());
    await settle();
    expect(text()).toContain("Loaded sheet");
    expect(text()).not.toContain("Opening…");
    expect(closed).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true);
  });

  it("opens in the same step once fetched, so the sheet's own focus rules run inside the tap", async () => {
    const { sheet, attempts, load } = deferredSheet();
    const fetched = sheet.preload();
    attempts[0].resolve();
    await fetched;
    await open(sheet);
    expect(text()).toContain("Loaded sheet");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("can be closed while its code is still coming, and returns focus to what opened it", async () => {
    const { sheet } = deferredSheet();
    const opener = await open(sheet);
    await press("Close");
    await settle();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(text()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("returns focus to what opened it after a sheet that arrived late is closed", async () => {
    const { sheet, attempts } = deferredSheet();
    const opener = await open(sheet);
    await act(async () => attempts[0].resolve());
    await settle();
    await press("Close");
    await settle();
    expect(document.activeElement).toBe(opener);
  });

  it("says when the code could not be fetched and offers Retry, then a reload", async () => {
    const { sheet, attempts, load } = deferredSheet();
    await open(sheet);
    await act(async () => attempts[0].reject());
    await settle();
    expect(text()).toContain("This didn't open");
    expect(text()).not.toContain("Reload page");
    await press("Try again");
    await act(async () => attempts[1].reject());
    await settle();
    expect(text()).toContain("Reload page");
    await press("Try again");
    await act(async () => attempts[2].resolve());
    await settle();
    expect(text()).toContain("Loaded sheet");
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("is a dialog of its own over an open sheet: reachable, and a press on it closes nothing behind", async () => {
    const { sheet, attempts } = deferredSheet();
    const behindClosed = vi.fn();
    const behind = { open: true, onClose: behindClosed, header: createElement(SheetTitle, null, "Sales"), children: createElement(Page, { Sheet: sheet }) };
    await act(async () => root.render(commerceIntl(createElement(EditorSheet, behind))));
    await settle();
    await act(async () => document.getElementById("opener")!.click());
    await act(async () => attempts[0].reject());
    await settle();
    const again = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Try again")!;
    expect(again.closest('[aria-hidden="true"]')).toBeNull();
    await act(async () => again.focus());
    await settle();
    expect(document.activeElement).toBe(again);
    await act(async () => {
      again.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
      again.click();
    });
    await settle();
    expect(attempts).toHaveLength(2);
    await act(async () => attempts[1].resolve());
    await settle();
    expect([...document.querySelectorAll('[role="dialog"]')].map((dialog) => dialog.textContent)).toEqual([expect.stringContaining("Sales"), expect.stringContaining("Loaded sheet")]);
    expect(behindClosed).not.toHaveBeenCalled();
  });

  it("tries again on opening when a warm-up failed", async () => {
    const { sheet, attempts, load } = deferredSheet();
    const warm = sheet.preload();
    attempts[0].reject();
    await warm;
    await open(sheet);
    expect(load).toHaveBeenCalledTimes(2);
    expect(text()).toContain("Opening…");
  });
});
