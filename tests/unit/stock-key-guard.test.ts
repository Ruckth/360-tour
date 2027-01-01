// @vitest-environment happy-dom
/*
 * The two key rules of the Stock pages and their sheets: Enter in a field never submits a form (only a button posts),
 * and the Enter, Tab or Space that ends a scanner's fast characters never presses a button or a link.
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
    createElement("div", { "data-enter-submits": true }, createElement("form", null, input("binName"))),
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

describe("a form that asks for Enter", () => {
  it("submits on a person's Enter, never on a scanner's", () => {
    key("A", "binName", { gap: 1000 });
    key("1", "binName", { gap: 120 });
    expect(key("Enter", "binName", { gap: 150 })).toBe(true);
    scans("8850000000017", "binName");
    expect(key("Enter", "binName", { gap: 10 })).toBe(false);
  });

  it("doesn't submit on a slow scanner's Enter, and still takes a person's", () => {
    const run = (text: string, gap: number, endGap = gap) => {
      [...text].forEach((char, index) => key(char, "binName", { gap: index ? gap : 1000 }));
      return key("Enter", "binName", { gap: endGap });
    };
    // A code of digits at 65 ms each: too slow to know it for a scan, far too long a number for a hand that fast.
    expect(run("8850000000017", 65)).toBe(false);
    expect(run("885123", 100)).toBe(false);
    // Words typed that fast, a short number, a long one typed one key at a time, and a stop before Enter.
    expect(run("Bamboo fan", 65)).toBe(true);
    expect(run("Fan 1200", 65)).toBe(true);
    expect(run("8850000000017", 130)).toBe(true);
    expect(run("8850000000017", 65, 600)).toBe(true);
  });
});

/** A scanner: characters as fast as it sends them, the first after `gap`. */
const scans = (code: string, id?: string, gap = 1000) => [...code].forEach((char, index) => key(char, id, { gap: index ? 10 : gap }));

describe("a scanner's Enter", () => {
  it("presses no button and no link right after a fast run", () => {
    for (const end of ["Enter", "Tab"]) {
      for (const id of ["post", "sheetPost", "link"]) {
        scans("8850", id);
        expect(key(end, id, { gap: 400 }), `${id} ${end}`).toBe(false);
      }
    }
    expect(pressed.filter((entry) => /Enter|Tab/.test(entry))).toEqual([]);
  });

  it("counts what was typed with nothing focused, and a Space inside a code", () => {
    scans("8850");
    expect(key("Enter", "post")).toBe(false);
    scans("DN-7");
    expect(key(" ", "post")).toBe(false);
    expect(key(" ", "post", { type: "keyup" })).toBe(false);
  });

  it("holds the rest of a code that stopped, for a few seconds after its fast part", () => {
    for (const stall of [400, 1200, 4000]) {
      scans("88500", "qty", 6000);
      scans("24", "post", stall);
      expect(key("Enter", "post"), `${stall} ms`).toBe(false);
      scans("88500", "qty", 6000);
      key("3", "post", { gap: stall });
      expect(key("Tab", "post"), `${stall} ms, one character`).toBe(false);
    }
  });

  it("holds a scanner set to send Tab and then Enter", () => {
    scans("8850", "qty");
    expect(key("Tab", "qty", { gap: 10 })).toBe(true);
    expect(key("Enter", "post", { gap: 10 })).toBe(false);
  });

  it("lets Tab go on from a button once it has moved there by hand", () => {
    scans("8850", "qty");
    key("Tab", "qty", { gap: 100 });
    key("Shift", "post", { gap: 50 });
    expect(key("Tab", "post", { gap: 100 })).toBe(true);
  });

  it("trusts a person who has moved on by hand", () => {
    // Two Tabs, an arrow or Escape: no scanner sends those, so the Enter after them is meant.
    scans("8850", "qty");
    key("Tab", "qty", { gap: 100 });
    key("Tab", "post", { gap: 100 });
    expect(key("Enter", "post", { gap: 100 })).toBe(true);
    scans("8850", "qty");
    key("ArrowRight", "qty", { gap: 100 });
    expect(key("Enter", "post", { gap: 100 })).toBe(true);
  });

  it("works on a person's first press: no single key, and no slow typing, arms it", () => {
    // Type a count, Tab, and Enter 150 ms later.
    key("8", "qty", { gap: 6000 });
    key("Tab", "qty", { gap: 200 });
    expect(key("Enter", "post", { gap: 150 })).toBe(true);
    // Type three digits at a person's speed, Tab to Cancel, then Space.
    for (const digit of "125") key(digit, "qty", { gap: 120 });
    key("Tab", "qty", { gap: 100 });
    expect(key(" ", "post", { gap: 150 })).toBe(true);
    expect(key(" ", "post", { type: "keyup" })).toBe(true);
    // A letter typed into a list, then Enter or Space on the option.
    for (const end of ["Enter", " "]) {
      key("c", "post", { gap: 6000 });
      expect(key(end, "post", { gap: 150 }), end).toBe(true);
    }
  });

  it("keeps a person's Space and Enter after a scan", () => {
    // Space is never a scanner's end: pressed at a person's speed it always presses.
    scans("8850000000017", "qty");
    expect(key(" ", "post", { gap: 150 })).toBe(true);
    expect(key(" ", "post", { type: "keyup" })).toBe(true);
    // Typing after the scan, at a person's speed, then Enter.
    key("7", "qty", { gap: 800 });
    expect(key("Enter", "post", { gap: 150 })).toBe(true);
  });

  it("leaves a keyboard user alone", () => {
    expect(key("Enter", "post")).toBe(true);
    expect(key("Tab", "post")).toBe(true);
    expect(key(" ", "post")).toBe(true);
    expect(key(" ", "post", { type: "keyup" })).toBe(true);
    expect(key(" ", "post")).toBe(true);
    scans("8850", "note");
    expect(key("Enter", "post", { gap: 600 })).toBe(true);
    // A shortcut is not typing, and Tab out of a field still moves on.
    key("k", "note", { gap: 600, ctrlKey: true });
    expect(key("Enter", "post")).toBe(true);
    scans("8850", "note");
    expect(key("Tab", "note")).toBe(true);
  });
});

describe("at Checkout, where Enter submits", () => {
  beforeEach(async () => {
    const input = (id: string, props: object) => createElement("input", { id, ...props });
    await act(async () => root.render(createElement(StockKeyGuard, { enterSubmits: true } as Parameters<typeof StockKeyGuard>[0], createElement("form", null,
      input("code", { type: "text" }), input("amount", { type: "text", inputMode: "decimal" }), createElement("button", { type: "button", id: "tile" }, "Tile")))));
  });

  it("takes a person's Enter in any field, and a scanner's in a text box such as a voucher code", () => {
    key("5", "amount", { gap: 1000 });
    expect(key("Enter", "amount", { gap: 200 })).toBe(true);
    scans("GV7Q2M4K9T", "code");
    expect(key("Enter", "code")).toBe(true);
  });

  it("submits no amount and presses no button on a scanner's Enter, and still presses on a person's", () => {
    scans("8850000000017", "amount");
    expect(key("Enter", "amount")).toBe(false);
    scans("8850000000017", "tile");
    expect(key("Enter", "tile")).toBe(false);
    expect(key("Enter", "tile", { gap: 1000 })).toBe(true);
  });
});
