import { addDays, weekdayOf } from "convex/shared/dates";

// Date chips in the spend dialog. A chip is remembered per device by name, so it follows the
// calendar: "Last week" next Monday means the week before that one.

export type SpendChip = "yesterday" | "last7" | "lastWeek" | "thisMonth";

export const SPEND_CHIPS: readonly { id: SpendChip; label: string }[] = [
  { id: "yesterday", label: "Yesterday" },
  { id: "last7", label: "Last 7 days" },
  { id: "lastWeek", label: "Last week" },
  { id: "thisMonth", label: "This month" },
];

/** Inclusive dates a chip covers, for `today` (YYYY-MM-DD, Asia/Bangkok). Weeks run Monday to Sunday. */
export function spendChipRange(chip: SpendChip, today: string): { from: string; to: string } {
  switch (chip) {
    case "yesterday": {
      const day = addDays(today, -1);
      return { from: day, to: day };
    }
    case "last7":
      return { from: addDays(today, -7), to: addDays(today, -1) };
    case "lastWeek": {
      const sinceMonday = (weekdayOf(today) + 6) % 7;
      const monday = addDays(today, -sinceMonday - 7);
      return { from: monday, to: addDays(monday, 6) };
    }
    case "thisMonth":
      return { from: `${today.slice(0, 8)}01`, to: today };
  }
}

/** The chip whose dates these are, or "" (hand-picked dates). */
export function chipFor(from: string, to: string, today: string): SpendChip | "" {
  return SPEND_CHIPS.find(({ id }) => {
    const range = spendChipRange(id, today);
    return range.from === from && range.to === to;
  })?.id ?? "";
}

const KEY = "marketing.spend.chip";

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

export function rememberSpendChip(chip: SpendChip) {
  try {
    window.localStorage.setItem(KEY, chip);
  } catch {
    // Ignore: the next spend just starts on This month.
  }
}
