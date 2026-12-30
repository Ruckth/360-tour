import { addDays, weekdayOf } from './dates';

/*
 * The date chips of the spend dialog (src/components/admin/marketing/spend-chips.ts) and of the Ask AI 'Record ad spend'
 * card: one rule for both. Dates are resort calendar dates (YYYY-MM-DD, Asia/Bangkok).
 */

export type SpendChip = 'yesterday' | 'last7' | 'lastWeek' | 'thisMonth' | 'lastMonth';

/** The Ask AI card's chips. The spend dialog also has 'lastMonth'. */
export const SPEND_CHIP_IDS = ['yesterday', 'last7', 'lastWeek', 'thisMonth'] as const;

/** Inclusive dates a chip covers, for `today` (YYYY-MM-DD, Asia/Bangkok). Weeks run Monday to Sunday. */
export function spendChipRange(chip: SpendChip, today: string): { from: string; to: string } {
  switch (chip) {
    case 'yesterday': {
      const day = addDays(today, -1);
      return { from: day, to: day };
    }
    case 'last7':
      return { from: addDays(today, -7), to: addDays(today, -1) };
    case 'lastWeek': {
      const sinceMonday = (weekdayOf(today) + 6) % 7;
      const monday = addDays(today, -sinceMonday - 7);
      return { from: monday, to: addDays(monday, 6) };
    }
    case 'thisMonth':
      return { from: `${today.slice(0, 8)}01`, to: today };
    case 'lastMonth': {
      const last = addDays(`${today.slice(0, 8)}01`, -1);
      return { from: `${last.slice(0, 8)}01`, to: last };
    }
  }
}
