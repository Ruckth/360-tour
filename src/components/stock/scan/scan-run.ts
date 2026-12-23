/**
 * What has to be put back when a run of keys turns out to be a scan, and what has to wait until it is known. The
 * listener (use-scan-target) puts a field's text back itself; a screen whose state changes with those keys (a count
 * being saved, the operation key of a post, a sheet's lines) takes part here.
 */
import { useEffect, useLayoutEffect, useRef } from "react";

export type ScanField = HTMLInputElement | HTMLTextAreaElement;
/** Where a run's keys went: a quantity box, a find box, an ordinary text field (which keeps them), or nowhere. */
export type ScanInto = "quantity" | "find" | "text" | "none";
/**
 * How to put things back. `late`: the run was taken for typing, and only now, with other things maybe done since, proves
 * to have been the first part of a code.
 */
export type ScanRestore = (late?: boolean) => void;
/** Puts everything back, newest first, so the earliest snapshot is the one that stands. */
export function restoreAll(restores: readonly ScanRestore[], late?: boolean) {
  for (const restore of [...restores].reverse()) restore(late);
}
/** Asked before a run's first key lands in `field`. Returns how to put things back if the run is a scan. */
export type ScanParticipant = (field: ScanField | null, into: ScanInto) => ScanRestore | undefined | void;

const participants = new Set<{ current: ScanParticipant }>();
let open: { promise: Promise<void>; resolve: () => void } | null = null;
let endNow: (() => void) | null = null;

/** Every restore the participants offer for a run that is reaching `field`. */
export function markParticipants(field: ScanField | null, into: ScanInto) {
  return [...participants].map((participant) => participant.current(field, into)).filter((restore): restore is ScanRestore => Boolean(restore));
}

export function useScanParticipant(participant: ScanParticipant) {
  const latest = useRef(participant);
  useLayoutEffect(() => { latest.current = participant; });
  useEffect(() => {
    participants.add(latest);
    return () => { participants.delete(latest); };
  }, []);
}

/** The listener: a run is open until it is judged. */
export function openScanRun(end: () => void) {
  endNow = end;
  if (open) return;
  let resolve = () => {};
  const promise = new Promise<void>((done) => { resolve = done; });
  open = { promise, resolve };
}

export function closeScanRun() {
  open?.resolve();
  open = null;
}

/**
 * While keys are coming that may be a scan: resolves once they are judged and put back. A server answer that changes
 * what the keys changed waits for it, so the answer is applied to what was there before them. Nothing to wait for:
 * undefined, so a caller can carry straight on.
 */
export const scanSettled = () => open?.promise;

/** Judges an open run now, for a screen that is closing and must send what it holds. */
export function endScanRun() {
  if (open) endNow?.();
}

/**
 * A scan is not an edit: what a retry is recognised by (a post's key) stands through it. `posting`: true while a post
 * is on its way, so a late put-back never undoes what a post since then has settled.
 */
export function useKeptThroughScan<T>(value: T, restore: (value: T) => void, posting: boolean) {
  const posts = useRef(0);
  useEffect(() => { if (posting) posts.current += 1; }, [posting]);
  useScanParticipant(() => {
    const sent = posts.current;
    return () => { if (posts.current === sent) restore(value); };
  });
}
