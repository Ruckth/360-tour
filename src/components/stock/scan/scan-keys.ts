/**
 * A handheld scanner is a keyboard: it types the code far faster than a person can, then usually sends Enter (some
 * are set to Tab, some to nothing). Cheap and wireless ones stop for a moment in the middle of a code. So keys are
 * read in runs: keys that follow each other closely are one run, and a run with any stretch as fast as a scanner is a
 * scan, all of it, from its first key.
 */

/** The longest pause between two characters that still reads as a scanner. A person can't keep this up. */
export const SCAN_MAX_GAP_MS = 50;
/** Keys no further apart than this are one run. */
export const SCAN_RUN_GAP_MS = 300;
/** A run that may only be the front of a scan is joined to one that starts this soon after its last key. */
export const SCAN_CARRY_MS = 900;
/** Shortest code taken as a scan when Enter or Tab ends it. */
const SCAN_MIN_LENGTH = 4;
/** A code of only digits needs this many: "1250" typed fast on a number pad is a quantity. */
const SCAN_MIN_DIGITS = 6;
/** With no key at the end, a code with letters needs this many: a word typed fast is not looked up. */
const SCAN_NO_END_LENGTH = 8;
/** A second end key (CR then LF) or a late one, right after a scan, is part of it. */
const TAIL_MS = 300;

export type ScanKey = Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "isComposing" | "timeStamp">;

export type ScanStep =
  /** The first character of a run. `joins`: it may belong to the run before, which was held for it. */
  | { kind: "start"; joins: boolean }
  /** Another character of the run. */
  | { kind: "char" }
  /** The run is over and was a scan. `joins`: with the held run before it, which is undone too. `steady`: every key came as fast. */
  | { kind: "scan"; code: string; joins: boolean; byKey: boolean; steady: boolean }
  /**
   * The run is over and was typing. `hold`: unless it turns out to be the front of a scan that stopped. `chars`: what it
   * typed, and `fast`: whether it all came as fast as a scanner sends, should it prove to be part of a code.
   */
  | { kind: "end"; hold: boolean; chars: string; byKey: boolean; fast: boolean }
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

const digitsOnly = (code: string) => /^\d+$/.test(code);

/** `best`: the most characters in a row that came as fast as a scanner sends them. */
function isScan(code: string, best: number, ended: boolean) {
  const digits = digitsOnly(code);
  if (best < (digits ? 3 : SCAN_MIN_LENGTH)) return false;
  return code.length >= (digits ? SCAN_MIN_DIGITS : ended ? SCAN_MIN_LENGTH : SCAN_NO_END_LENGTH);
}

/** A run kept after it ended: the front of a scan that stopped, or a scan with no end key whose last keys may follow. */
type Front = { chars: string; best: number; at: number; scanned: boolean };

export function createScanReader() {
  let chars = "";
  let last = 0;
  let streak = 0;
  let best = 0;
  let allFast = true;
  let ended = -Infinity;
  let front: Front | null = null;
  let joined: Front | null = null;

  /** The run is over. `byKey`: Enter or Tab ended it. */
  function judge(byKey: boolean, at: number): ScanStep {
    const run = { chars, best, allFast };
    const before = joined;
    chars = "";
    joined = null;
    const scan = (code: string, joins: boolean): ScanStep => {
      ended = at;
      if (!byKey) front = { chars: code, best: run.best, at: last, scanned: true };
      return { kind: "scan", code, joins, byKey, steady: run.allFast && !joins };
    };
    const code = run.chars.trim();
    const own = isScan(code, run.best, byKey);
    if (before && !own) {
      const whole = `${before.chars}${run.chars}`.trim();
      // The last keys of a scan already read, or a front whose rest has now come.
      const tail = run.allFast && (run.chars.length >= 2 || (byKey && at - last <= SCAN_MAX_GAP_MS));
      if (before.scanned ? tail : isScan(whole, Math.max(before.best, run.best), byKey)) return scan(whole, true);
    }
    if (before && own && !before.scanned) return scan(`${before.chars}${run.chars}`.trim(), true);
    if (own) return scan(code, false);
    const hold = !byKey && run.best >= 3;
    if (hold) front = { chars: run.chars, best: run.best, at: last, scanned: false };
    return { kind: "end", hold, chars: run.chars, byKey, fast: run.allFast && run.chars.length >= 2 };
  }

  return {
    push(event: ScanKey): ScanStep {
      // Shift only makes the next character a capital, or a symbol.
      if (event.key === "Shift" || event.key === "CapsLock") return { kind: "other" };
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing) {
        front = null;
        return chars ? judge(false, event.timeStamp) : { kind: "other" };
      }
      if (event.key === "Enter" || event.key === "Tab") {
        if (chars && event.timeStamp - last <= SCAN_RUN_GAP_MS) return judge(true, event.timeStamp);
        return event.timeStamp - ended <= TAIL_MS ? { kind: "tail" } : { kind: "other" };
      }
      const char = scanChar(event);
      // Backspace, an arrow, Escape: a person, and whatever came before is finished.
      if (char === null) return chars ? judge(false, event.timeStamp) : { kind: "other" };
      const gap = event.timeStamp - last;
      last = event.timeStamp;
      if (!chars || gap > SCAN_RUN_GAP_MS) {
        joined = front && event.timeStamp - front.at <= SCAN_CARRY_MS ? front : null;
        front = null;
        chars = char;
        streak = best = 1;
        allFast = true;
        return { kind: "start", joins: Boolean(joined) };
      }
      chars += char;
      streak = gap <= SCAN_MAX_GAP_MS ? streak + 1 : 1;
      allFast &&= gap <= SCAN_MAX_GAP_MS;
      best = Math.max(best, streak);
      return { kind: "char" };
    },
    /** True while a run is open. */
    running: () => chars !== "",
    /** The run is over if it has been silent for longer than a run can be by `at`. */
    expire(at: number): ScanStep | null {
      return chars && at - last > SCAN_RUN_GAP_MS ? judge(false, last + SCAN_RUN_GAP_MS) : null;
    },
    /** The run is over now: the silence has passed, or the person tapped or left. */
    stop(): ScanStep | null {
      return chars ? judge(false, last + SCAN_RUN_GAP_MS) : null;
    },
    /** Nothing held over: the person has gone on by hand. */
    forget() {
      front = null;
    },
  };
}
