/**
 * A scanner that stops for long enough inside a code is read as two runs: the first can look like typing and leave its
 * digits in a box. So the runs of the last few seconds are kept, with what each did to the boxes, until a lookup says
 * whether they were the start of a code.
 */
import { fieldKey, fieldName, into, setValue } from "./scan-field";
import type { ScanField, ScanRestore } from "./scan-run";

/** How long a run can still turn out to be part of a code. */
export const SCAN_CONTEXT_MS = 5000;
/** A code is rarely cut more than once; this many runs are tried in front of it. */
const PARTS = 3;

type Touched = { field: ScanField; before: string; after: string; key: string };
export type Past = {
  chars: string;
  /** When its last key came. */
  at: number;
  /** Judged a scan, and so looked up and already put back. Otherwise it was taken for typing. */
  scan: boolean;
  /** Enter or Tab ended it: no code goes on past one. */
  byKey: boolean;
  /** As fast as a scanner sends. */
  fast: boolean;
  touched: Touched[];
  restores: ScanRestore[];
};
export type ScanDoubt = {
  /** The box the digits are in, what it says, and what it said before them. */
  box: string;
  now: string;
  before: string;
  putBack: () => void;
};

/** What a typing run left in the boxes it touched. */
export const seal = (values: readonly [ScanField, string][]): Touched[] =>
  values.filter(([field]) => into(field) !== "text").map(([field, before]) => ({ field, before, after: field.value, key: fieldKey(field) }));

const untouched = ({ field, after, key }: Touched) => field.isConnected && field.value === after && fieldKey(field) === key;

/** Puts the boxes back to before these runs, newest first. A box changed since, or now showing another item, is left. */
export function putBackPast(parts: readonly Past[]) {
  for (const past of [...parts].reverse()) {
    const same = past.touched.filter(untouched);
    if (past.touched.length && !same.length) continue;
    for (const { field, before, after } of same) if (before !== after) setValue(field, before);
    for (const restore of [...past.restores].reverse()) restore(true);
  }
}

/** The runs a code may go on from: those at the end that no key closed. */
export function openParts(history: readonly Past[]) {
  let from = history.length;
  while (from > 0 && !history[from - 1].byKey) from -= 1;
  return history.slice(from);
}

/** The first of "what came just before + `rest`" that is an item, with the runs it takes in. */
export async function findWhole(parts: readonly Past[], rest: string, known: (code: string) => Promise<boolean>) {
  for (let count = 1; count <= Math.min(PARTS, parts.length); count += 1) {
    const taken = parts.slice(-count);
    const code = `${taken.map((past) => past.chars).join("")}${rest}`.trim();
    if (code.length >= 4 && await known(code)) return { code, taken };
  }
  return null;
}

/** The first box these runs left digits in, to be named to the person when nothing matches. */
export function doubtOf(parts: readonly Past[]): ScanDoubt | undefined {
  const boxes = new Map<ScanField, Touched>();
  for (const past of parts) {
    for (const touched of past.touched) boxes.set(touched.field, { ...touched, before: boxes.get(touched.field)?.before ?? touched.before });
  }
  const box = [...boxes.values()].find((touched) => untouched(touched) && touched.after !== touched.before && /\d/.test(touched.after));
  if (!box) return undefined;
  return { box: fieldName(box.field), now: box.after, before: box.before, putBack: () => putBackPast(parts) };
}
