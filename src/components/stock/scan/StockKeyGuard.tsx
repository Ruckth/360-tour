import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { SCAN_MAX_GAP_MS } from "./scan-keys";

/** A scanner's Enter follows its last character at once. Longer than any stop in the middle of a code. */
const AFTER_TYPING_MS = 500;
/** A person doesn't type this many characters this close together: it takes a scanner to arm the guard. */
const FAST_RUN = 4;
/** The rest of a code that stopped: it comes this soon after the fast part, and its end key at once. */
const TAIL_WITHIN_MS = 5000;
const AT_ONCE_MS = 100;
/**
 * A slow scanner can't be told from fast typing by its pace, but by what it types: this many digits, none further
 * apart than this, with Enter as close behind them. A person who does type so is only left to press the button.
 */
const CODE_DIGITS = 6;
const CODE_GAP_MS = 100;
/** What Enter, Tab or Space act on. A field is not here: its Enter is held back only from submitting. */
const PRESSABLE = [
  "button", "a[href]", "summary", "[role=button]", "[role=link]", '[role^="menuitem"]', "[role=option]", "[role=tab]", "[role=switch]", "[role=checkbox]", "[role=radio]",
  'input[type="button"]', 'input[type="submit"]', 'input[type="reset"]', 'input[type="checkbox"]', 'input[type="radio"]', 'input[type="image"]', 'input[type="file"]',
].join(",");
/** Keys no scanner sends. After one, or a second Tab, it is a person at the keyboard. */
const BY_HAND = /^(Arrow(Up|Down|Left|Right)|Escape|Backspace|Delete|Home|End|Page(Up|Down))$/;
/** Inputs that Enter presses, rather than submitting the form around them. */
const PRESSED_BY_ENTER = new Set(["button", "submit", "reset", "image", "file"]);

const takesNumber = (field: HTMLInputElement) => field.type === "number" || field.inputMode === "decimal" || field.inputMode === "numeric";

/**
 * The key rules of the Stock pages and their sheets (React hands a sheet's keys up to here). A barcode scanner is a
 * keyboard that ends a code with Enter or Tab, so:
 * - Enter in a field never submits a form; only a button posts. Search boxes still search. A short form that posts no
 *   stock can ask for Enter back with `data-enter-submits`; a scanner's Enter, or a slow one's after a long number,
 *   still doesn't submit it.
 * - Right after a scanner's fast characters, or the rest of a code that stopped, Enter, Tab and Space do nothing on a
 *   button or a link. A person's own presses always work.
 * `enterSubmits` (Checkout): Enter in a field still submits its form, and so does a code scanned into a text box, such as
 * a voucher's. Only a code that ran into a number box, an amount or a quantity, submits nothing.
 */
export function StockKeyGuard({ children, enterSubmits = false }: { children: ReactNode; enterSubmits?: boolean }) {
  /** The last character, how many have come this fast in a row, and when a scanner's run of them last ended. */
  const typed = useRef(-Infinity);
  const streak = useRef(0);
  const scanned = useRef(-Infinity);
  /** Digits among the characters that came close enough together to be one code. */
  const digits = useRef(0);
  const lastKey = useRef("");
  const spaceHeld = useRef(false);

  // Heard on the window: a scanner also types while nothing here has the focus.
  useEffect(() => {
    const note = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Shift") return;
      if (event.key.length === 1) {
        if (event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const digit = /\d/.test(event.key) || /^(Digit|Numpad)\d$/.test(event.code) ? 1 : 0;
          digits.current = (event.timeStamp - typed.current <= CODE_GAP_MS ? digits.current : 0) + digit;
          streak.current = event.timeStamp - typed.current <= SCAN_MAX_GAP_MS ? streak.current + 1 : 1;
          typed.current = event.timeStamp;
          if (streak.current >= FAST_RUN) scanned.current = event.timeStamp;
        }
      } else if (BY_HAND.test(event.key) || (event.key === "Tab" && lastKey.current === "Tab")) {
        typed.current = -Infinity;
        scanned.current = -Infinity;
        streak.current = 0;
        digits.current = 0;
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

  /** Whether this key is the one a scanner ends a code with. Space isn't one: only one inside a code, as fast. */
  function fromScanner({ key, timeStamp }: KeyboardEvent) {
    const since = timeStamp - typed.current;
    if (since > (key === " " ? SCAN_MAX_GAP_MS : AFTER_TYPING_MS)) return false;
    if (streak.current >= FAST_RUN) return true;
    return typed.current - scanned.current <= TAIL_WITHIN_MS && since <= AT_ONCE_MS;
  }

  /** Whether this Enter ends a long number typed fast. */
  function afterCode({ timeStamp }: KeyboardEvent) {
    return digits.current >= CODE_DIGITS && timeStamp - typed.current <= CODE_GAP_MS;
  }

  function onKeyDownCapture(event: KeyboardEvent) {
    if (event.key !== "Enter" && event.key !== "Tab" && event.key !== " ") return;
    if (!(event.target as Element).closest(PRESSABLE) || !fromScanner(event)) return;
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
    if (!field.form || field.closest('[role="search"]')) return;
    if (enterSubmits && !takesNumber(field)) return;
    if (!(enterSubmits || field.closest("[data-enter-submits]")) || fromScanner(event) || afterCode(event)) event.preventDefault();
  }

  return (
    <div className="contents" onKeyDownCapture={onKeyDownCapture} onKeyUpCapture={onKeyUpCapture} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
