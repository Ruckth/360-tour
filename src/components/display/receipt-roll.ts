import type { DisplayLine } from "convex/shared/displayTypes";

/**
 * Which receipt rows are new, changed or gone between two renders of the customer display.
 * Display rows carry no ids (the whitelist), so a row is known by its content, its name and its order:
 * an order's rows are added, changed or removed, never reordered.
 */

export const rowKey = (line: Pick<DisplayLine, "name">, index: number) => `${index}:${line.name}`;

export type RowDiff = {
  /** For each row in `next`, its index in `prev`, or null if it is new. */
  from: (number | null)[];
  /** Indexes in `next` of rows that weren't there before. A row that only moved (a row above it went) isn't new. */
  added: number[];
  /** Indexes in `next` of rows still there whose quantity, price or notes changed, in place or after a move. */
  changed: number[];
  /** Indexes in `prev` of rows that are gone. A row that only moved isn't gone. */
  removed: number[];
};

const sameRow = (a: DisplayLine, b: DisplayLine) => JSON.stringify(a) === JSON.stringify(b);
/** The same item, its coupon share aside (`discount`, `couponDiscount` and `total` move with the share). */
const sameItem = (a: DisplayLine, b: DisplayLine) =>
  a.name === b.name && a.detail === b.detail && a.qty === b.qty && a.unitPrice === b.unitPrice && a.price === b.price && a.deposit === b.deposit;
const sameName = (a: DisplayLine, b: DisplayLine) => a.name === b.name;

/** `printed`: how many of `prev`'s rows are on the paper; the rest wait to print. */
export function diffRows(prev: readonly DisplayLine[], next: readonly DisplayLine[], printed = prev.length): RowDiff {
  const from: (number | null)[] = next.map((line, index) => (prev[index] && sameRow(prev[index], line) ? index : null));
  const taken = new Set(from);
  // The rest, in order: an identical row that moved, else the same item with a recalculated coupon share, else the
  // same name. Each `prev` row matches once, between the rows matched above and below it, so matches never cross.
  for (const same of [sameRow, sameItem, sameName]) {
    next.forEach((line, index) => {
      if (from[index] !== null) return;
      const low = Math.max(-1, ...from.slice(0, index).map((at) => at ?? -1));
      const high = Math.min(prev.length, ...from.slice(index + 1).map((at) => at ?? prev.length));
      const fits: number[] = [];
      for (let at = low + 1; at < high; at++) if (!taken.has(at) && same(prev[at], line)) fits.push(at);
      // By name alone the row may be a waiting one that changed: given a printed row's place it would show without
      // printing. So a waiting row of that name wins; the worst case is a printed row that prints again.
      const at = same === sameName ? (fits.find((at) => at >= printed) ?? fits[0]) : fits[0];
      if (at === undefined) return;
      from[index] = at;
      taken.add(at);
    });
  }
  return {
    from,
    added: from.flatMap((at, index) => (at === null ? [index] : [])),
    changed: from.flatMap((at, index) => (at !== null && !sameRow(prev[at], next[index]) ? [index] : [])),
    removed: prev.flatMap((_, index) => (taken.has(index) ? [] : [index])),
  };
}

/**
 * How many positions of `next` count as printed when `printed` positions of `prev` were (the paper's rows,
 * then its paid footer). Everything up to the last printed row still there stays, a row new above it shows in
 * place, and what follows it prints. A printed footer stays while no row follows the printed ones.
 */
export function stillPrinted({ from }: RowDiff, prevRows: number, printed: number) {
  const kept = from.reduce<number>((last, at, index) => (at !== null && at < printed ? index + 1 : last), 0);
  return kept === from.length && printed > prevRows ? kept + printed - prevRows : kept;
}
