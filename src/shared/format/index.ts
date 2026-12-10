/**
 * Shared money, number, and date/time presentation helpers for `src/`.
 *
 * Canonical units:
 * - Money is always passed as integer minor units (satang for THB, cents for USD/EUR/GBP).
 * - Calendar dates are `"YYYY-MM-DD"` strings (formatted in UTC so browser zones never shift a day).
 * - Instants are epoch milliseconds (formatted in `Asia/Bangkok` by default).
 */
export {
  formatMoney,
  formatMoneyRange,
  formatNumber,
} from "./money";
export {
  formatDate,
  formatDateTime,
  formatDateRange,
} from "./dates";
