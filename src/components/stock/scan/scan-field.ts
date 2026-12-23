/** Reading and putting back the fields a scanner types into. */
import type { ScanField, ScanInto } from "./scan-run";

const QUANTITY = "[data-count-entry], [inputmode=numeric], [inputmode=decimal], [type=number]";
/** Inputs that take no text: a scan with the cursor on one was not typed into anything. */
const TEXTLESS = new Set(["button", "checkbox", "radio", "submit", "reset", "image", "file", "range", "color"]);

export const textField = (at: EventTarget | null): ScanField | null =>
  (at instanceof HTMLTextAreaElement || (at instanceof HTMLInputElement && !TEXTLESS.has(at.type)) ? at : null);

export function into(field: ScanField | null): ScanInto {
  if (!field) return "none";
  if (field.closest("[data-scan-find]")) return "find";
  return field.matches(QUANTITY) ? "quantity" : "text";
}

/**
 * A page's own search box. What lands there with no end key is already the search: emptying the box, or opening the
 * item's count over the list, would take the row someone is about to tap.
 */
export const searchBox = (field: ScanField | null) => Boolean(field?.closest('[data-scan-find="search"]'));

/** Sets an input's text the way typing does, so React hears of it. */
export function setValue(field: ScanField, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** What a box is called in a message: the item it counts, else its label. */
export const fieldName = (field: ScanField) =>
  field.dataset.scanName || field.getAttribute("aria-label") || field.labels?.[0]?.textContent?.trim() || "";

/** Which line or item the box stands for now: one input serves every item of a one-by-one count. */
export const fieldKey = (field: ScanField) => field.dataset.line ?? field.dataset.scanKey ?? field.id;
