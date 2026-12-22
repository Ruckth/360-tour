/**
 * A handheld scanner is a keyboard: it types the code far faster than a person can, then usually sends Enter (some
 * are set to Tab, some to nothing). This reads the keys and says when they were a scan.
 */

/** The longest pause between two characters of one scan. A person can't keep this up for a whole code. */
export const SCAN_MAX_GAP_MS = 50;
/** Shortest code taken as a scan when Enter or Tab ends it. */
export const SCAN_MIN_LENGTH = 4;
/** With no key at the end, only a longer burst followed by silence counts. */
export const SCAN_NO_END_LENGTH = 8;
export const SCAN_IDLE_MS = 150;
/** A second end key (CR then LF) or a late one, right after a scan, is part of it. */
const TAIL_MS = 300;

export type ScanKey = Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "isComposing" | "timeStamp">;

export type ScanStep =
  /** The first character of what may turn out to be a scan. */
  | { kind: "start" }
  | { kind: "scan"; code: string }
  /** An extra end key of the scan just read: it must not press anything. */
  | { kind: "tail" }
  | { kind: "other" };

/**
 * The character a key stands for. With a Thai (or French, …) keyboard layout the digit keys type other letters, and a
 * scanner sends key positions, so a non-ASCII character is read from the position instead.
 */
function scanChar({ key, code, shiftKey }: ScanKey): string | null {
  if (key.length !== 1) return null;
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(code);
  if (digit && !shiftKey) return digit[1];
  if (key >= " " && key <= "~") return key;
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return shiftKey ? letter[1] : letter[1].toLowerCase();
  return code === "Minus" ? "-" : key;
}

export function createScanReader() {
  let chars = "";
  let last = 0;
  let ended = -Infinity;

  function take(at: number): ScanStep {
    const code = chars.trim();
    chars = "";
    ended = at;
    return { kind: "scan", code };
  }

  return {
    push(event: ScanKey): ScanStep {
      // Shift only makes the next character a capital, or a symbol.
      if (event.key === "Shift" || event.key === "CapsLock") return { kind: "other" };
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing) {
        chars = "";
        return { kind: "other" };
      }
      if (event.key === "Enter" || event.key === "Tab") {
        if (chars.length >= SCAN_MIN_LENGTH && event.timeStamp - last <= 2 * SCAN_MAX_GAP_MS) return take(event.timeStamp);
        chars = "";
        return event.timeStamp - ended <= TAIL_MS ? { kind: "tail" } : { kind: "other" };
      }
      const char = scanChar(event);
      if (char === null) {
        chars = "";
        return { kind: "other" };
      }
      const starts = chars === "" || event.timeStamp - last > SCAN_MAX_GAP_MS;
      chars = starts ? char : chars + char;
      last = event.timeStamp;
      return starts ? { kind: "start" } : { kind: "other" };
    },
    /** True while a burst long enough to be a scan with no end key is waiting for silence. */
    waiting: () => chars.length >= SCAN_NO_END_LENGTH,
    /** The silence after such a burst has passed. */
    idle(): string | null {
      if (chars.length < SCAN_NO_END_LENGTH) return null;
      const step = take(last + SCAN_IDLE_MS);
      return step.kind === "scan" ? step.code : null;
    },
  };
}
