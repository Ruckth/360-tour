import { useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createScanReader, SCAN_IDLE_MS } from "./scan-keys";

export type ScanTarget = {
  /** A code was scanned while this page or sheet is in front. Absent: the keys are only guarded. */
  onScan?: (code: string) => void;
  /**
   * The first key of a possible scan is about to land in `field`, a quantity box. Returns how to put back exactly what
   * the keys change, for a box whose changes are more than its text (autosave, drafts).
   */
  mark?: (field: HTMLInputElement) => (() => void) | undefined;
  /** A code was scanned while another window covers this one. */
  onIgnored?: () => void;
  /** Takes only scans typed into its own field (`ownProps`), such as the barcode field of one variant. */
  ownField?: boolean;
};

type Registered = { id: string; target: RefObject<ScanTarget> };
type Field = HTMLInputElement | HTMLTextAreaElement;
type Burst = { field: Field | null; value: string; restore?: () => void };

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

function pick(field: Field | null) {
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
function setValue(field: Field, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * One listener for every target, ahead of the page's own: a scan's Enter never submits a form or presses a button, and
 * what it typed into a quantity box is taken out again before anything can save it. Text typed into an ordinary text
 * field (a lot code, a delivery reference) stays: it was scanned into it on purpose.
 */
function listen() {
  const reader = createScanReader();
  let burst: Burst | null = null;
  let idle = 0;

  function finish(code: string) {
    const typed = burst;
    burst = null;
    const field = typed?.field?.isConnected ? typed.field : null;
    const finds = Boolean(field?.closest("[data-scan-find]"));
    const quantity = Boolean(field?.matches(QUANTITY));
    if (field && !finds && !quantity) return;
    if (field && typed) {
      if (quantity && typed.restore) typed.restore();
      else if (field.value !== typed.value) setValue(field, typed.value);
    }
    if (!code) return;
    const { take, covered } = pick(field);
    if (take) take.onScan?.(code);
    else covered?.onIgnored?.();
  }

  function onKeyDown(event: KeyboardEvent) {
    window.clearTimeout(idle);
    const step = reader.push(event);
    if (step.kind === "start") {
      const at = event.target;
      const field = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement ? at : null;
      const restore = field instanceof HTMLInputElement && field.matches(QUANTITY) ? pick(field).take?.mark?.(field) : undefined;
      burst = { field, value: field?.value ?? "", restore };
    }
    if (step.kind === "scan" || step.kind === "tail") {
      event.preventDefault();
      event.stopPropagation();
    }
    if (step.kind === "scan") finish(step.code);
    else if (reader.waiting()) {
      idle = window.setTimeout(() => {
        const code = reader.idle();
        if (code !== null) finish(code);
      }, SCAN_IDLE_MS);
    }
  }

  window.addEventListener("keydown", onKeyDown, true);
  return () => {
    window.clearTimeout(idle);
    window.removeEventListener("keydown", onKeyDown, true);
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
