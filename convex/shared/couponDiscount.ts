/** The most a percent coupon takes off. */
export const MAX_COUPON_PERCENT = 100;

/**
 * A whole number over 100 given as a percent means baht: nobody means 500% off. The coupon builder switches its unit to
 * ฿ when one is typed with % selected (coupon-form.ts discountFromTyping); an Ask AI coupon card reads it the same way.
 */
export const percentMeansBaht = (whole: number) => Number.isSafeInteger(whole) && whole > MAX_COUPON_PERCENT;
