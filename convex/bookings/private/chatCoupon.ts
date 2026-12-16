import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { resortTodayIso } from '../../shared/time';
import { guestCouponFromHistory } from '../../shared/guestCouponCode';
import { evaluateOffer, normalizeCouponCode, type OfferResult } from '../../shared/offers';
import { couponForNewUse, couponVersion, resolveCouponCode } from '../../marketing/model';
import { quoteBookableStay, type StayInput } from './bookingWrites';

import type { ChatCouponSnapshot } from '../../shared/chatCouponTypes';
import { refuse } from '../../shared/refuse';

/** Latest explicit guest choice, with withdrawals and replacements applied in transcript order. */
export async function activeGuestCoupon(ctx: QueryCtx | MutationCtx, sessionId: Id<'conversations'>) {
  const messages = await ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', sessionId)).order('desc').take(100);
  return guestCouponFromHistory(messages.reverse().filter(message => message.role === 'user').map(message => message.content));
}

/** A model may repeat the guest's current code, never choose one from the catalog or stale history. */
export async function assertGuestSuppliedCoupon(ctx: QueryCtx | MutationCtx, sessionId: Id<'conversations'>, code: string) {
  if (!/^[A-Z0-9-]{3,32}$/.test(code)) refuse('refused', 'Ask the guest for a valid coupon code.');
  if (await activeGuestCoupon(ctx, sessionId) !== code) {
    refuse('refused', 'Only a coupon code supplied by this guest can be quoted. Ask the guest for their code.');
  }
}

/** Uses the same offer engine, live rules, counters and accommodation basis as checkout. */
export async function quoteChatStay(ctx: QueryCtx | MutationCtx, input: StayInput & { couponCode?: string }) {
  const stay = await quoteBookableStay(ctx, input);
  if (stay.property.rangedPrice) refuse('refused', 'Share the villa booking link so the guest can review the price range and deposit. Coupons are evaluated when the final price is set.');
  const code = normalizeCouponCode(input.couponCode ?? '');
  // A guest's invite code quotes the stays friend offer; who may use it is checked when the stay is booked.
  const coupon = code ? (await resolveCouponCode(ctx, code, 'stay'))?.coupon ?? null : null;
  const rules = coupon ? await couponVersion(ctx, coupon._id, coupon.currentVersion) : null;
  let offer: OfferResult = evaluateOffer({
    lines: [{ id: 'accommodation', kind: 'accommodation', propertySlug: stay.property.slug,
      checkIn: input.checkIn, checkOut: input.checkOut, nights: stay.nights, amount: stay.quote.subtotal }],
    directDiscountPercent: stay.property.directDiscountPercent, today: resortTodayIso(), currency: stay.property.currency,
    ...(coupon && rules ? { coupon: couponForNewUse(coupon, rules) } : {})
  });
  if (code && !coupon) offer = { ...offer, couponStatus: 'invalid', problem: { code: 'not_found' } };
  return { ...stay, offer, coupon: code ? {
    code, ...(coupon ? { couponId: coupon._id, version: coupon.currentVersion } : {}),
    status: offer.couponStatus === 'none' ? 'invalid' as const : offer.couponStatus,
    discount: offer.couponDiscount, capped: offer.capped, ...(offer.problem ? { problem: offer.problem } : {})
  } : undefined };
}

export function couponSnapshotIdentity(coupon: ChatCouponSnapshot | undefined) {
  if (!coupon) return '';
  return JSON.stringify([coupon.code, coupon.couponId, coupon.version, coupon.status, coupon.discount, coupon.capped,
    coupon.problem ? Object.entries(coupon.problem).sort(([a], [b]) => a.localeCompare(b)) : null]);
}
