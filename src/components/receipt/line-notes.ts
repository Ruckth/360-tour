import type { DisplayCoupon, DisplayLine } from "convex/shared/displayTypes";
import { maskVoucherCodes } from "convex/shared/voucherCode";

/** The message keys a receipt of DisplayLine rows needs, the same in each namespace that shows one (Display, GuestReceipt). */
type NoteKey = "qtyTimes" | "priceWas" | "lineDiscount" | "lineCoupon" | "lineDeposit" | "lineDepositApplied" | "lineDepositSurplus";
type Translate = (key: NoteKey, values: Record<string, string | number>) => string;

/**
 * The notes under one receipt row, as the customer display and the guest's receipt both print them:
 * detail, quantity, a changed price, the staff discount apart from the coupon's share (`discount`
 * includes it), the coupon share, and advance payments. Voucher codes are masked.
 */
export function receiptLineNotes(line: DisplayLine, coupon: DisplayCoupon | null, t: Translate, money: (amount: number) => string): string[] {
  const staffDiscount = line.discount - line.couponDiscount;
  return [
    line.detail ? maskVoucherCodes(line.detail) : null,
    line.qty > 1 ? t("qtyTimes", { qty: line.qty, price: money(line.price) }) : null,
    line.price !== line.unitPrice ? t("priceWas", { price: money(line.unitPrice) }) : null,
    staffDiscount > 0 ? t("lineDiscount", { amount: money(staffDiscount) }) : null,
    line.couponDiscount > 0 && coupon ? t("lineCoupon", { amount: money(line.couponDiscount), code: coupon.code }) : null,
    line.deposit > 0 ? t(line.depositSurplus ? "lineDepositApplied" : "lineDeposit", { amount: money(line.deposit) }) : null,
    line.depositSurplus ? t("lineDepositSurplus", { amount: money(line.depositSurplus) }) : null,
  ].filter((note) => note !== null);
}

/** What the receipt calls money paid before checkout, worded as the order had it: applied from a pickup's advance, or paid in advance. */
export const advanceKey = (lines: readonly DisplayLine[]) => (lines.some((line) => line.depositSurplus) ? "advanceApplied" : "paidInAdvance");
