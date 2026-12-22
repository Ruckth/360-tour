import { useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createScanReader, SCAN_CARRY_MS, SCAN_RUN_GAP_MS, type ScanStep } from "./scan-keys";
import { closeScanRun, markParticipants, openScanRun, type ScanField, type ScanInto } from "./scan-run";

export type ScanTarget = {
  /** A code was scanned while this page or sheet is in front. Absent: the keys are only guarded. */
  onScan?: (code: string) => void;
  /** A code was scanned while another window covers this one. */
  onIgnored?: () => void;
  /** Takes only scans typed into its own field (`ownProps`), such as the barcode field of one variant. */
  ownField?: boolean;
};

type Registered = { id: string; target: RefObject<ScanTarget> };
/** What one run has touched: each field's text before its first key there, and what else to put back. */
type Run = { at: ScanField | null; fields: Set<ScanField | null>; values: [ScanField, string][]; restores: (() => void)[] };

const targets = new Set<Registered>();

const QUANTITY = "[data-count-entry], [inputmode=numeric], [inputmode=decimal], [type=number]";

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
  };
}

/** Sets an input's text the way typing does, so React hears of it. */
function setValue(field: ScanField, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Inputs that take no text: a scan with the cursor on one was not typed into anything. */
const TEXTLESS = new Set(["button", "checkbox", "radio", "submit", "reset", "image", "file", "range", "color"]);
const textField = (at: EventTarget | null): ScanField | null =>
  (at instanceof HTMLTextAreaElement || (at instanceof HTMLInputElement && !TEXTLESS.has(at.type)) ? at : null);

function into(field: ScanField | null): ScanInto {
  if (!field) return "none";
  if (field.closest("[data-scan-find]")) return "find";
  return field.matches(QUANTITY) ? "quantity" : "text";
}

/** Before a key lands somewhere the run hasn't been yet. */
function capture(run: Run, field: ScanField | null) {
  if (run.fields.has(field)) return;
  run.fields.add(field);
  if (field) run.values.push([field, field.value]);
  run.restores.push(...markParticipants(field, into(field)));
}

/** Text typed into an ordinary text field (a lot code, a delivery reference) stays: it was scanned into it on purpose. */
function putBack(run: Run) {
  for (const [field, value] of run.values) {
    if (field.isConnected && into(field) !== "text" && field.value !== value) setValue(field, value);
  }
  // Newest first, so the earliest snapshot is the one that stands.
  for (const restore of [...run.restores].reverse()) restore();
}

/**
 * One listener for every target, ahead of the page's own: a scan's Enter never submits a form or presses a button, and
 * what it typed into a quantity box is taken out again before anything can save it.
 */
function listen() {
  const reader = createScanReader();
  let run: Run | null = null;
  /** The run before, too short to judge alone: put back too if the next one completes a scan. */
  let front: Run | null = null;
  let idle = 0;
  let carry = 0;

  const settle = () => { if (!run && !front) closeScanRun(); };
  function dropFront() {
    window.clearTimeout(carry);
    front = null;
  }

  function finish(step: ScanStep | null) {
    if (!step || (step.kind !== "scan" && step.kind !== "end")) return;
    window.clearTimeout(idle);
    const done = run;
    run = null;
    if (step.kind === "end") {
      dropFront();
      if (step.hold) {
        front = done;
        carry = window.setTimeout(() => { reader.forget(); front = null; settle(); }, SCAN_CARRY_MS);
      }
      return settle();
    }
    const field = done?.at?.isConnected ? done.at : null;
    if (done) putBack(done);
    if (step.joins && front) putBack(front);
    dropFront();
    // Whatever waited for these keys runs now, on what was there before them.
    closeScanRun();
    if (!step.code || into(field) === "text") return;
    const { take, covered } = pick(field);
    if (take?.onScan) return take.onScan(step.code);
    // No screen here goes on to another box, so this one is left: what is typed next must not land in it.
    if (field && into(field) === "quantity") field.blur();
    covered?.onIgnored?.();
  }

  const endNow = () => {
    finish(reader.stop());
    reader.forget();
    dropFront();
    settle();
  };

  function onKeyDown(event: KeyboardEvent) {
    finish(reader.expire(event.timeStamp));
    const step = reader.push(event);
    if (step.kind === "start") {
      if (!step.joins) dropFront();
      else window.clearTimeout(carry);
      run = { at: textField(event.target), fields: new Set(), values: [], restores: [] };
      openScanRun(endNow);
    }
    if (run && (step.kind === "start" || step.kind === "char")) capture(run, textField(event.target));
    if (step.kind === "scan" || step.kind === "tail") {
      event.preventDefault();
      event.stopPropagation();
    }
    finish(step);
    window.clearTimeout(idle);
    if (reader.running()) idle = window.setTimeout(() => finish(reader.stop()), SCAN_RUN_GAP_MS);
  }

  window.addEventListener("keydown", onKeyDown, true);
  // A tap ends what was being typed: a scanner doesn't tap.
  window.addEventListener("pointerdown", endNow, true);
  return () => {
    endNow();
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("pointerdown", endNow, true);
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
