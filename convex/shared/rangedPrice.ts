import { ConvexError, v, type Infer } from 'convex/values';
import { DAY_MS } from './time';
import { MAX_ORDER, MAX_PRICE } from './orderMath';

// Amounts use the two-decimal currencies supported by this checkout. See https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts.
const stripeMinimum = new Map([['THB', 1000], ['USD', 50], ['EUR', 50], ['GBP', 30], ['AUD', 50], ['SGD', 50]]);

export const PICKUP_WINDOW_MS = 90 * DAY_MS;

export function validPickupDeadline(pickupBy: number | undefined, now = Date.now()): pickupBy is number {
  return pickupBy !== undefined && Number.isSafeInteger(pickupBy) && pickupBy > now && pickupBy <= now + PICKUP_WINDOW_MS;
}

export function onlineRangeMinimum(currency: string) {
  return stripeMinimum.get(currency.toUpperCase());
}

export const rangedPriceValidator = v.object({
  minimum: v.number(),
  maximum: v.number(),
  deposit: v.number(),
  conditions: v.string(),
  cancellationPolicy: v.optional(v.string()),
});

export type RangedPrice = Infer<typeof rangedPriceValidator>;

export function assertRangedPrice(range: RangedPrice): void {
  if (![range.deposit, range.minimum, range.maximum].every(Number.isSafeInteger)
      || range.deposit < 1 || range.minimum < range.deposit || range.maximum <= range.minimum || range.maximum > MAX_PRICE) {
    throw new ConvexError('Enter a positive deposit at or below the minimum and a maximum above the minimum within the unit price limit.');
  }
  if (!range.conditions.trim() || range.conditions.length > 1000 || (range.cancellationPolicy?.length ?? 0) > 1000) {
    throw new ConvexError('Explain how the final price is determined. Each policy must fit within 1,000 characters.');
  }
}

export function rangeAmounts(range: RangedPrice, quantity: number) {
  assertRangedPrice(range);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || range.maximum * quantity > MAX_ORDER) {
    throw new ConvexError('The maximum total exceeds the allowed order limit or the quantity is invalid.');
  }
  return { minimum: range.minimum * quantity, maximum: range.maximum * quantity, deposit: range.deposit * quantity };
}

export function sameRangedPrice(a: RangedPrice | undefined, b: RangedPrice | undefined): boolean {
  return a === b || !!(a && b && a.minimum === b.minimum && a.maximum === b.maximum &&
    a.deposit === b.deposit && a.conditions === b.conditions && a.cancellationPolicy === b.cancellationPolicy);
}

const cancellationByLocale: Record<string, string> = {
  "de": "Bei Stornierung wird die Anzahlung vollständig erstattet.",
  "en": "Full deposit refund on cancellation.",
  "es": "El depósito se reembolsa íntegramente al cancelar.",
  "fr": "L’acompte est intégralement remboursé en cas d’annulation.",
  "hi": "रद्द करने पर पूरी जमा राशि वापस मिलेगी।",
  "it": "In caso di annullamento l’acconto viene rimborsato per intero.",
  "ja": "キャンセル時は予約金を全額返金します。",
  "ko": "취소 시 예약금을 전액 환불합니다.",
  "ru": "При отмене депозит возвращается полностью.",
  "th": "คืนเงินมัดจำเต็มจำนวนเมื่อยกเลิก",
  "zh-CN": "取消时全额退还订金。"
};

export const DEFAULT_RANGE_CANCELLATION = cancellationByLocale.en;

export function defaultRangeCancellation(locale: string) {
  return Object.prototype.hasOwnProperty.call(cancellationByLocale, locale) ? cancellationByLocale[locale] : DEFAULT_RANGE_CANCELLATION;
}

export function assertFinalRangePrice(range: RangedPrice, price: number, reason: string) {
  if (!Number.isSafeInteger(price) || price < range.minimum || price > range.maximum || !reason.trim() || reason.length > 1000) {
    throw new ConvexError('Enter a price inside the agreed range and explain which disclosed condition applies (1–1,000 characters).');
  }
}
