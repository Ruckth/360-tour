// @vitest-environment happy-dom
/*
 * The two key rules of the Stock pages and their sheets, whatever a scanner's timing: Enter in a field never submits a
 * form (only a button posts), and Enter, Tab or Space right after typing never presses a button or a link.
 */
import { act, createElement } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StockKeyGuard } from "@/components/stock/scan/StockKeyGuard";

let root: Root;
let clock = 10_000;
const pressed: string[] = [];
const seen: string[] = [];

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clock += 10_000;
  pressed.length = 0;
  seen.length = 0;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const button = (id: string) => createElement("button", { type: "button", id, onKeyDown: (event: { key: string }) => { pressed.push(`${id}:${event.key}`); } }, id);
  const input = (id: string, type = "text") => createElement("input", { id, type, onKeyDown: (event: { key: string }) => { seen.push(`${id}:${event.key}`); } });
  await act(async () => root.render(createElement(StockKeyGuard, null,
    createElement("form", null, input("qty", "number"), input("note"), input("tick", "checkbox"), createElement("textarea", { id: "reason" }), button("post")),
    createElement("form", { role: "search" }, input("find", "search")),
    createElement("a", { href: "/admin/stock/balances", id: "link" }, "Balances"),
    createPortal(createElement("form", null, input("sheetQty"), button("sheetPost")), document.body))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** Sends one key to `id` (or the page itself) and says whether the browser would still act on it. */
function key(value: string, id?: string, { gap = 10, type = "keydown", ctrlKey = false } = {}) {
  const event = new KeyboardEvent(type, { key: value, bubbles: true, cancelable: true, ctrlKey });
  Object.defineProperty(event, "timeStamp", { value: (clock += gap) });
  (id ? document.getElementById(id)! : document.body).dispatchEvent(event);
  return !event.defaultPrevented;
}

describe("Enter in a field", () => {
  it("never submits a form, on the page or in a sheet", () => {
    for (const id of ["qty", "note", "tick", "sheetQty"]) expect(key("Enter", id), id).toBe(false);
    // The field still gets the key, so a count can move on to the next item.
    expect(seen).toContain("qty:Enter");
  });

  it("still searches, and still starts a new line in a long text", () => {
    expect(key("Enter", "find")).toBe(true);
    expect(key("Enter", "reason")).toBe(true);
  });
});

describe("a scanner's Enter", () => {
  it("presses no button and no link right after typing", () => {
    for (const end of ["Enter", "Tab"]) {
      for (const id of ["post", "sheetPost", "link"]) {
        key("8", id);
        expect(key(end, id, { gap: 400 }), `${id} ${end}`).toBe(false);
      }
    }
    expect(pressed.filter((entry) => /Enter|Tab/.test(entry))).toEqual([]);
  });

  it("counts what was typed with nothing focused, and a Space that would press the button", () => {
    key("8");
    expect(key("Enter", "post")).toBe(false);
    key("A", "post");
    expect(key(" ", "post")).toBe(false);
    expect(key(" ", "post", { type: "keyup" })).toBe(false);
  });

  it("holds a scanner set to send Tab and then Enter", () => {
    key("8", "qty");
    expect(key("Tab", "qty", { gap: 100 })).toBe(true);
    expect(key("Enter", "post", { gap: 100 })).toBe(false);
  });

  it("lets Tab go on from a button once it has moved there by hand", () => {
    key("8", "qty");
    key("Tab", "qty", { gap: 100 });
    key("Shift", "post", { gap: 50 });
    expect(key("Tab", "post", { gap: 100 })).toBe(true);
  });

  it("trusts a person who has moved on by hand", () => {
    // Two Tabs, an arrow or Escape: no scanner sends those, so the Enter after them is meant.
    key("8", "qty");
    key("Tab", "qty", { gap: 100 });
    key("Tab", "post", { gap: 100 });
    expect(key("Enter", "post", { gap: 100 })).toBe(true);
    key("8", "qty", { gap: 600 });
    key("ArrowRight", "qty", { gap: 100 });
    expect(key("Enter", "post", { gap: 100 })).toBe(true);
  });

  it("leaves a keyboard user alone", () => {
    expect(key("Enter", "post")).toBe(true);
    expect(key("Tab", "post")).toBe(true);
    expect(key(" ", "post")).toBe(true);
    expect(key(" ", "post", { type: "keyup" })).toBe(true);
    expect(key(" ", "post")).toBe(true);
    key("8", "note");
    expect(key("Enter", "post", { gap: 600 })).toBe(true);
    // A shortcut is not typing, and Tab out of a field still moves on.
    key("k", "note", { gap: 600, ctrlKey: true });
    expect(key("Enter", "post")).toBe(true);
    key("8", "note", { gap: 600 });
    expect(key("Tab", "note")).toBe(true);
  });
});
