/** "2 referrals to decide", "99+ referrals to decide". */
export function referralsText(count: number, capped = false) {
  return `${count}${capped ? "+" : ""} ${count === 1 && !capped ? "referral" : "referrals"} to decide`;
}

/**
 * "1 coupon ends within 2 days", "3 coupons end within 2 days"; "3+ coupons end…" when only the
 * newest active coupons were read.
 */
export const couponsEndingText = (count: number, capped = false) =>
  `${count}${capped ? "+" : ""} ${count === 1 && !capped ? "coupon ends" : "coupons end"} within 2 days`;
