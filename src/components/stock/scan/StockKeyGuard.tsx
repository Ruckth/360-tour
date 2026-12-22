import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

/** A scanner's Enter follows its last character at once. Longer than any stop in the middle of a code. */
const AFTER_TYPING_MS = 500;
/** What Enter, Tab or Space act on. A field is not here: its Enter is held back only from submitting. */
const PRESSABLE = [
  "button", "a[href]", "summary", "[role=button]", "[role=link]", '[role^="menuitem"]', "[role=option]", "[role=tab]", "[role=switch]", "[role=checkbox]", "[role=radio]",
  'input[type="button"]', 'input[type="submit"]', 'input[type="reset"]', 'input[type="checkbox"]', 'input[type="radio"]', 'input[type="image"]', 'input[type="file"]',
].join(",");
/** Keys no scanner sends. After one, or a second Tab, it is a person at the keyboard. */
const BY_HAND = /^(Arrow(Up|Down|Left|Right)|Escape|Backspace|Delete|Home|End|Page(Up|Down))$/;
/** Inputs that Enter presses, rather than submitting the form around them. */
const PRESSED_BY_ENTER = new Set(["button", "submit", "reset", "image", "file"]);

/**
 * The key rules of the Stock pages and their sheets (React hands a sheet's keys up to here). A barcode scanner is a
 * keyboard that ends a code with Enter or Tab, and no timing tells a slow or stalling one from a person, so:
 * - Enter in a field never submits a form; only a button posts. Search boxes still search.
 * - Right after a typed character, Enter, Tab and Space do nothing on a button or a link.
 */
export function StockKeyGuard({ children }: { children: ReactNode }) {
  const typed = useRef(-Infinity);
  const lastKey = useRef("");
  const spaceHeld = useRef(false);

  // Heard on the window: a scanner also types while nothing here has the focus.
  useEffect(() => {
    const note = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Shift") return;
      if (event.key.length === 1) {
        if (event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) typed.current = event.timeStamp;
      } else if (BY_HAND.test(event.key) || (event.key === "Tab" && lastKey.current === "Tab")) {
        typed.current = -Infinity;
      }
      lastKey.current = event.key;
    };
    window.addEventListener("keydown", note, true);
    return () => window.removeEventListener("keydown", note, true);
  }, []);

  function hold(event: KeyboardEvent) {
    event.preventDefault();
    event.stopPropagation();
  }

  function onKeyDownCapture(event: KeyboardEvent) {
    if (event.key !== "Enter" && event.key !== "Tab" && event.key !== " ") return;
    if (event.timeStamp - typed.current > AFTER_TYPING_MS || !(event.target as Element).closest(PRESSABLE)) return;
    // A button also presses when the Space key comes up.
    if (event.key === " ") spaceHeld.current = true;
    hold(event);
  }

  function onKeyUpCapture(event: KeyboardEvent) {
    if (event.key !== " " || !spaceHeld.current) return;
    spaceHeld.current = false;
    hold(event);
  }

  function onKeyDown(event: KeyboardEvent) {
    const field = event.target;
    if (event.key !== "Enter" || !(field instanceof HTMLInputElement) || PRESSED_BY_ENTER.has(field.type)) return;
    if (field.form && !field.closest('[role="search"]')) event.preventDefault();
  }

  return (
    <div className="contents" onKeyDownCapture={onKeyDownCapture} onKeyUpCapture={onKeyUpCapture} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
