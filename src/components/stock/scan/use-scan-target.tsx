import { useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { barcodeCheckDigitOk, isPrintedNumber } from "convex/shared/commerce/barcode";
import { fieldName, into, searchBox, setValue, textField } from "./scan-field";
import { createScanReader, SCAN_CARRY_MS, SCAN_RUN_GAP_MS, type ScanStep } from "./scan-keys";
import { doubtOf, findWhole, openParts, putBackPast, SCAN_CONTEXT_MS, seal, type Past, type ScanDoubt } from "./scan-past";
import { closeScanRun, markParticipants, openScanRun, restoreAll, type ScanField, type ScanRestore } from "./scan-run";

export type { ScanDoubt };
/**
 * `from`: the box the code was typed in. `doubt`: nothing matches, and a box was left with digits of it.
 * `searched`: no end key, in the page's own search box, which keeps the code: a search, so nothing may open over it.
 * `steady`: every key came as fast as a scanner sends, so it is not a person whose keypad has a 000 key.
 */
export type ScanRead = { from: ScanField | null; doubt?: ScanDoubt; searched?: boolean; steady?: boolean };

export type ScanTarget = {
  /** A code was scanned while this page or sheet is in front. Absent: the keys are only guarded. */
  onScan?: (code: string, read: ScanRead) => void;
  /** Whether a code is an item's, asked only when a scanner may have stopped in the middle of one. */
  known?: (code: string) => Promise<boolean>;
  /** Leaves the box a code was read in, so what is typed next can't go there. Default: blurs it. */
  leave?: (field: ScanField) => void;
  /** A whole code went into a text field, which keeps it: say so, and offer the item. `undo` takes it out again. */
  onTextScan?: (code: string, read: { field: string; undo: () => void }) => void;
  /** A code was scanned while another window covers this one. */
  onIgnored?: (doubt?: ScanDoubt) => void;
  /** Where no screen here takes scans: a box was left with digits of a code. */
  onDoubt?: (doubt: ScanDoubt) => void;
  /** Takes only scans typed into its own field (`ownProps`), such as the barcode field of one variant. */
  ownField?: boolean;
};

type Registered = { id: string; target: RefObject<ScanTarget> };
/** What one run has touched: each field's text before its first key there, and what else to put back. */
type Run = { at: ScanField | null; fields: Set<ScanField | null>; values: [ScanField, string][]; restores: ScanRestore[]; last: number };

const targets = new Set<Registered>();

/** The window on top: dialogs are added to the page in the order they open. */
function topDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((node) => node.getAttribute("data-state") !== "closed").at(-1) ?? null;
}

function inFront({ id }: Registered, dialog: Element | null) {
  const marks = [...(dialog ?? document).querySelectorAll(`[data-scan-mark="${CSS.escape(id)}"]`)];
  return dialog ? marks.length > 0 : marks.some((mark) => !mark.closest('[role="dialog"]'));
}

function pick(field: ScanField | null) {
  const all = [...targets].reverse();
  const front = all.filter((entry) => inFront(entry, topDialog()));
  const own = field && front.find((entry) => entry.target.current.ownField && field.closest(`[data-scan-field="${CSS.escape(entry.id)}"]`));
  const main = front.find((entry) => !entry.target.current.ownField && entry.target.current.onScan);
  return {
    take: (own || main)?.target.current,
    covered: own || main || front.length ? undefined : all.find((entry) => entry.target.current.onIgnored)?.target.current,
    notice: front.find((entry) => entry.target.current.onDoubt)?.target.current,
  };
}

/** Before a key lands somewhere the run hasn't been yet. */
function capture(run: Run, field: ScanField | null) {
  if (run.fields.has(field)) return;
  run.fields.add(field);
  if (field) run.values.push([field, field.value]);
  run.restores.push(...markParticipants(field, into(field)));
}

/** Text typed into an ordinary text field (a lot code, a delivery reference) stays: it may have been scanned on purpose. */
function putBack(run: Run) {
  for (const [field, value] of run.values) {
    if (field.isConnected && into(field) !== "text" && field.value !== value) setValue(field, value);
  }
  restoreAll(run.restores);
}

/** A quantity box a code was read in is left, so what is typed next can't go there. */
function leaveBox(field: ScanField | null, target: ScanTarget | undefined) {
  if (!field || into(field) !== "quantity") return;
  if (target?.leave) target.leave(field);
  else field.blur();
}

/** A printed barcode number whose check digit fits: hardly the first part of a longer one. */
const whole = (code: string) => /^(\d{8}|\d{12,14})$/.test(code) && barcodeCheckDigitOk(code);
/** Keys a scanner may send besides its characters. Any other is a person, and what came before is finished with. */
const SCANNER_KEYS = new Set(["Enter", "Tab", "Shift", "CapsLock", "Unidentified", "Process", "Dead"]);

/**
 * One listener for every target, ahead of the page's own: a scan's Enter never submits a form or presses a button, and
 * what it typed into a quantity box is taken out again before anything can save it.
 */
function listen() {
  const reader = createScanReader();
  let run: Run | null = null;
  /** The run before, too short to judge alone: put back too if the next one completes a scan. */
  let front: Run | null = null;
  /** The runs of the last few seconds, which may yet prove to be the start of a code. */
  let history: Past[] = [];
  /** A scan with no end key that may not be all of its code: looked up once the rest has had time to come. */
  let held: { fire: () => void; drop: () => void } | null = null;
  /** Lookups go one at a time, in the order the codes came. */
  let busy: Promise<void> | null = null;
  let idle = 0;
  let carry = 0;

  const settle = () => { if (!run && !front) closeScanRun(); };
  function dropFront() {
    window.clearTimeout(carry);
    front = null;
  }

  function queue(task: () => void | Promise<void>) {
    if (!busy) {
      const running = task();
      if (!running) return;
      busy = running;
    } else busy = busy.then(task);
    const mine: Promise<void> = busy.catch(() => {}).then(() => { if (busy === mine) busy = null; });
    busy = mine;
  }

  /** A scan has been read and put back: to the screen in front, after asking whether it was all of its code. */
  function dispatch(past: Past, before: Past[], field: ScanField | null) {
    const { take, covered, notice } = pick(field);
    const target = take ?? covered;
    const say = (code: string, doubt?: ScanDoubt) => {
      if (take?.onScan) return take.onScan(code, { from: field, doubt, steady: past.fast });
      // No screen here goes on to another box, so this one is left.
      leaveBox(field, target);
      if (doubt && notice?.onDoubt) return notice.onDoubt(doubt);
      covered?.onIgnored?.(doubt);
    };
    const known = target?.known;
    if (!before.length || !known) return queue(() => say(past.chars, doubtOf(before)));
    leaveBox(field, target);
    queue(async () => {
      if (await known(past.chars).catch(() => false)) {
        history = [];
        return say(past.chars);
      }
      const hit = await findWhole(before, past.chars, known).catch(() => null);
      if (!hit) return say(past.chars, doubtOf(before));
      putBackPast(hit.taken);
      history = [];
      say(hit.code);
    });
  }

  /** A run taken for typing: it may be the rest of a code that stopped. */
  function typed(past: Past) {
    const before = openParts(history);
    history.push(past);
    const prior = before.at(-1);
    // Typing after typing is only a code cut in two when both came as fast as a scanner sends.
    if (!prior || !(prior.scan || (prior.fast && past.fast))) return;
    const field = past.touched[0]?.field ?? null;
    const { take } = pick(field);
    const known = take?.known;
    if (!known || !take.onScan) return;
    queue(async () => {
      // The first part was an item after all: what follows is the person.
      if (prior.scan && await known(prior.chars).catch(() => false)) {
        history = [];
        return;
      }
      const hit = await findWhole(before, past.chars, known).catch(() => null);
      if (hit) {
        putBackPast([...hit.taken, past]);
        history = [];
        return take.onScan!(hit.code, { from: field, searched: !past.byKey && searchBox(field) });
      }
      const doubt = prior.scan ? doubtOf([...before, past]) : undefined;
      if (doubt) take.onScan!(prior.chars, { from: field, doubt });
    });
  }

  /** A whole code that landed in a text field: said, never silent. */
  function typedIntoText(field: ScanField, code: string, before: string, restores: ScanRestore[]) {
    const { take } = pick(field);
    if (!take?.onTextScan || code.length < 8) return;
    const after = field.value;
    const tell = () => take.onTextScan!(code, {
      field: fieldName(field),
      undo: () => {
        if (!field.isConnected || field.value !== after) return;
        setValue(field, before);
        // Taking it out is not an edit of the entry: what the screen kept for it stands.
        restoreAll(restores, true);
      },
    });
    if (isPrintedNumber(code)) return tell();
    queue(async () => { if (await take.known?.(code).catch(() => false)) tell(); });
  }

  function finish(step: ScanStep | null) {
    if (!step || (step.kind !== "scan" && step.kind !== "end")) return;
    window.clearTimeout(idle);
    const done = run;
    run = null;
    if (step.kind === "scan" && step.joins) held?.drop();
    else held?.fire();
    if (step.kind === "end") {
      dropFront();
      if (step.hold) {
        front = done;
        carry = window.setTimeout(() => { reader.forget(); front = null; settle(); }, SCAN_CARRY_MS);
      }
      settle();
      if (done) {
        typed({ chars: step.chars, at: done.last, scan: false, byKey: step.byKey, fast: step.fast, touched: seal(done.values), restores: done.restores });
      }
      return;
    }
    const field = done?.at?.isConnected ? done.at : null;
    const joined = step.joins ? front : null;
    const textBefore = field && [...(joined?.values ?? []), ...(done?.values ?? [])].find(([at]) => at === field)?.[1];
    const searched = !step.byKey && searchBox(field);
    if (!searched) {
      if (done) putBack(done);
      if (joined) putBack(joined);
    }
    dropFront();
    // Whatever waited for these keys runs now, on what was there before them.
    closeScanRun();
    if (!step.code) return;
    // The run it went on from is part of this one.
    if (step.joins) history.pop();
    // Asked at once: the box already shows what was typed, so there is nothing to wait for and nothing to move.
    if (searched) {
      history = [];
      return queue(() => pick(field).take?.onScan?.(step.code, { from: field, searched }));
    }
    if (field && into(field) === "text") {
      history = [];
      return typedIntoText(field, step.code, textBefore ?? "", [...(joined?.restores ?? []), ...(done?.restores ?? [])]);
    }
    const past: Past = { chars: step.code, at: done?.last ?? 0, scan: true, byKey: step.byKey, fast: step.steady, touched: [], restores: [] };
    const before = openParts(history);
    history.push(past);
    if (step.byKey || whole(step.code)) return dispatch(past, before, field);
    const { take, covered } = pick(field);
    leaveBox(field, take ?? covered);
    const fire = () => {
      drop();
      dispatch(past, before, field);
    };
    const timer = window.setTimeout(() => { if (!run) fire(); }, SCAN_CARRY_MS - SCAN_RUN_GAP_MS);
    const drop = () => {
      window.clearTimeout(timer);
      held = null;
    };
    held = { fire, drop };
  }

  const endNow = () => {
    finish(reader.stop());
    held?.fire();
    reader.forget();
    dropFront();
    settle();
  };
  /** A person at work: nothing before it is part of a code. */
  const byHand = () => {
    endNow();
    history = [];
  };

  function onKeyDown(event: KeyboardEvent) {
    finish(reader.expire(event.timeStamp));
    const step = reader.push(event);
    if (step.kind === "start") {
      if (!step.joins) {
        dropFront();
        held?.fire();
      } else window.clearTimeout(carry);
      history = history.filter((past) => event.timeStamp - past.at <= SCAN_CONTEXT_MS);
      run = { at: textField(event.target), fields: new Set(), values: [], restores: [], last: event.timeStamp };
      openScanRun(endNow);
    }
    if (run && (step.kind === "start" || step.kind === "char")) {
      capture(run, textField(event.target));
      run.last = event.timeStamp;
    }
    if (step.kind === "scan" || step.kind === "tail") {
      event.preventDefault();
      event.stopPropagation();
    }
    finish(step);
    if (event.ctrlKey || event.metaKey || (event.key.length > 1 && !SCANNER_KEYS.has(event.key))) history = [];
    window.clearTimeout(idle);
    if (reader.running()) idle = window.setTimeout(() => finish(reader.stop()), SCAN_RUN_GAP_MS);
  }

  window.addEventListener("keydown", onKeyDown, true);
  // A tap ends what was being typed: a scanner doesn't tap.
  window.addEventListener("pointerdown", byHand, true);
  return () => {
    byHand();
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("pointerdown", byHand, true);
  };
}

let stopListening: (() => void) | null = null;

/**
 * Makes a page or sheet the place scans go while it is in front. Render `marker` inside it (and inside any other window
 * it opens that should keep taking scans); `ownProps` goes around the field of an `ownField` target.
 */
export function useScanTarget(target: ScanTarget): { marker: ReactNode; ownProps: { "data-scan-field": string; "data-scan-find": "" } } {
  const id = useId();
  const latest = useRef(target);
  useLayoutEffect(() => { latest.current = target; });
  useEffect(() => {
    const entry = { id, target: latest };
    targets.add(entry);
    stopListening ??= listen();
    return () => {
      targets.delete(entry);
      if (targets.size) return;
      stopListening?.();
      stopListening = null;
    };
  }, [id]);
  return {
    marker: <span hidden data-scan-mark={id} />,
    ownProps: { "data-scan-field": id, "data-scan-find": "" },
  };
}
