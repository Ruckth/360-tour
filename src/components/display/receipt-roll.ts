import type { DisplayLine } from "convex/shared/displayTypes";

/**
 * Which receipt rows are new, changed or gone between two renders of the customer display.
 * Display rows carry no ids (the whitelist), so a row is known by its position plus its name.
 */

export const rowKey = (line: Pick<DisplayLine, "name">, index: number) => `${index}:${line.name}`;

export type RowDiff = {
  /** Indexes in `next` of rows that weren't there before. */
  added: number[];
  /** Indexes in `next` of rows still there whose quantity, price or notes changed. */
  changed: number[];
  /** Indexes in `prev` of rows that are gone. */
  removed: number[];
};

const sameRow = (a: DisplayLine, b: DisplayLine) => JSON.stringify(a) === JSON.stringify(b);

export function diffRows(prev: readonly DisplayLine[], next: readonly DisplayLine[]): RowDiff {
  const before = new Map(prev.map((line, index) => [rowKey(line, index), line]));
  const after = new Set(next.map(rowKey));
  const added: number[] = [];
  const changed: number[] = [];
  next.forEach((line, index) => {
    const old = before.get(rowKey(line, index));
    if (!old) added.push(index);
    else if (!sameRow(old, line)) changed.push(index);
  });
  const removed = prev.flatMap((line, index) => (after.has(rowKey(line, index)) ? [] : [index]));
  return { added, changed, removed };
}
