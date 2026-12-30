import { spendChipRange, type SpendChip } from "convex/shared/spendRanges";

// Date chips in the spend dialog. A chip is remembered per device by name, so it follows the
// calendar: "Last week" next Monday means the week before that one.

export { spendChipRange, type SpendChip };

export const SPEND_CHIPS: readonly { id: SpendChip; label: string }[] = [
  { id: "yesterday", label: "Yesterday" },
  { id: "last7", label: "Last 7 days" },
  { id: "lastWeek", label: "Last week" },
  { id: "thisMonth", label: "This month" },
  { id: "lastMonth", label: "Last month" },
];

/** The chip whose dates these are, or "" (hand-picked dates). */
export function chipFor(from: string, to: string, today: string): SpendChip | "" {
  return SPEND_CHIPS.find(({ id }) => {
    const range = spendChipRange(id, today);
    return range.from === from && range.to === to;
  })?.id ?? "";
}

const KEY = "marketing.spend.chip";

/** Days 1 to 5 are when last month's bill arrives. */
export const billsLastMonth = (today: string) => Number(today.slice(8)) <= 5;

/** The chip this device used last, or null. */
export function rememberedSpendChip(): SpendChip | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(KEY);
    return SPEND_CHIPS.find(({ id }) => id === stored)?.id ?? null;
  } catch {
    return null;
  }
}

/** Last month is never remembered: recording a bill early in the month is not the chip for the rest of it. */
export function rememberSpendChip(chip: SpendChip) {
  if (chip === "lastMonth") return;
  try {
    window.localStorage.setItem(KEY, chip);
  } catch {
    // Ignore: the next spend just starts on This month.
  }
}
