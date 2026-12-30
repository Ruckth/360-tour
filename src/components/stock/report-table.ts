/**
 * Stock › Valuation report tables (Margins, Losses). From `xl` a fixed-layout table; below it a list, one row per entry.
 * Money columns are wide enough for "−฿99,999,999.99" in the mono figures and counts for "99,999,999"; the first column
 * (the item or reason, with its details and cost flag beneath) takes what is left.
 */
export const REPORT_LIST = "divide-y divide-border xl:hidden";
export const REPORT_TABLE = "hidden w-full table-fixed text-left text-sm xl:table";
export const MONEY_COLUMN = "w-40";
export const COUNT_COLUMN = "w-28";
export const TEXT_COLUMN = "w-36";
