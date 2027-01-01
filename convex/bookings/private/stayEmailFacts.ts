import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import type { EffectiveSettings } from '../../shared/siteSettings';
import { checkoutBalance, partPaid, stayMoney } from '../../shared/stayMoney';
import type { BookingEmailKind, StayFacts } from './guestEmailLayout';
import { guestSiteBase } from './tripDelivery';

/** The stay's own page to review an offer or pay, in the guest's language; null without a site address or token. */
export function stayPayUrl(booking: Doc<'bookings'>, locale: MessageLanguage): string | null {
	const base = guestSiteBase();
	if (!base || !booking.accessToken) return null;
	const url = new URL(`${base}${locale === 'en' ? '' : `/${locale}`}/booking/pay`);
	url.searchParams.set('bookingId', booking._id);
	url.searchParams.set('token', booking.accessToken);
	return url.toString();
}

/** What a guest email of this kind says about the stay as it is now. */
export async function stayEmailFacts(
	ctx: QueryCtx, booking: Doc<'bookings'>, settings: EffectiveSettings, email: { kind: BookingEmailKind | 'owner_confirmed'; locale: MessageLanguage; tripLink: string | null },
): Promise<StayFacts> {
	const property = await ctx.db.get(booking.propertyId);
	const stay: StayFacts = {
		guestName: booking.guestName, villa: property?.name ?? settings.businessName, checkIn: booking.checkIn, checkOut: booking.checkOut,
		nights: booking.nights, guests: booking.guests, total: booking.total, currency: booking.currency, tripLink: email.tripLink,
	};
	const part = email.kind === 'stay_confirmed' || email.kind === 'booking_update' ? partPaid(booking) : null;
	if (part) stay.part = { ...part, payLink: stayPayUrl(booking, email.locale) };
	const code = booking.rangeOffer?.couponCode, notUsed = booking.rangeFinal?.couponNotUsed;
	if (code && notUsed && (email.kind === 'stay_confirmed' || email.kind === 'booking_update')) stay.codeNotUsed = { code, better: notUsed.code === 'direct_better' };
	if (email.kind === 'booking_update' && booking.rangeOffer) {
		stay.rangeUpdate = {
			minimumTotal: booking.rangeOffer.minimumTotal, maximumTotal: booking.rangeOffer.maximumTotal, condition: booking.rangeFinal?.condition,
			credit: stayMoney(booking).net, amountDue: checkoutBalance(booking), payLink: stayPayUrl(booking, email.locale),
		};
	}
	if (email.kind === 'stay_cancelled' && (booking.cancelledBy === 'system:expiry' || booking.cancelledBy === 'system:stripe')
		&& booking.rangeOffer && booking.paymentStatus === 'refunded') stay.unavailableRefund = stayMoney(booking).refunded;
	return stay;
}
