import type { DisplayLine } from "convex/shared/displayTypes";

/**
 * Which receipt rows are new, changed or gone between two renders of the customer display.
 * Display rows carry no ids (the whitelist), so a row is known by its position plus its name.
 */

export const rowKey = (line: Pick<DisplayLine, "name">, index: number) => `${index}:${line.name}`;

export type RowDiff = {
  /** Indexes in `next` of rows that weren't there before. A row that only moved (a row above it went) isn't new. */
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
  const removed = prev.flatMap((line, index) => (after.has(rowKey(line, index)) ? [] : [index]));
  // Rows whose key went away, each to be matched once by an identical row that moved.
  const moved = removed.map((index) => prev[index]);
  const added: number[] = [];
  const changed: number[] = [];
  next.forEach((line, index) => {
    const old = before.get(rowKey(line, index));
    if (old) {
      if (!sameRow(old, line)) changed.push(index);
      return;
    }
    const match = moved.findIndex((row) => sameRow(row, line));
    if (match === -1) added.push(index);
    else moved.splice(match, 1);
  });
  return { added, changed, removed };
}
