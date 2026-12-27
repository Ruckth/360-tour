import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { getEffectiveSettings } from '../../settings/model';
import { addDaysIso } from '../../shared/dates';
import { guestPolicyFrom } from '../../shared/guestPolicy';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import type { StayMessage } from '../../shared/notifications/types';
import { resortTodayIso } from '../../shared/time';
import { writeEmail } from './apps/email';
import { stayContent } from './content';
import type { StaySubject } from './subjects';

const NIGHTS = 5;
/** An invented stay in one of the resort's villas: no guest's data, and no link that opens anything. */
async function sampleStay(ctx: QueryCtx, locale: MessageLanguage, now: number): Promise<StaySubject | null> {
	const property = await ctx.db.query('properties').first();
	if (!property) return null;
	const site = await getEffectiveSettings(ctx), checkIn = addDaysIso(resortTodayIso(now), 7);
	const stay = {
		_id: '' as Doc<'bookings'>['_id'], _creationTime: now, propertyId: property._id, guestName: 'Sample Guest', guestPhone: '', guestLocale: locale,
		checkIn, checkOut: addDaysIso(checkIn, NIGHTS), nights: NIGHTS, guests: 2, total: 4_500_000, subtotal: 4_500_000, currency: site.currency,
		status: 'confirmed', paymentStatus: 'pending', createdAt: now,
	} as Doc<'bookings'>;
	return { stay, person: { name: stay.guestName, locale }, times: guestPolicyFrom(site), happening: { booked: now, start: now, end: now }, flight: 'pickup' };
}

/** What a guest would get, with sample data, for the signed-in person to look at. */
export async function sampleEmail(ctx: QueryCtx, message: StayMessage, locale: MessageLanguage, to: string, now = Date.now()) {
	const subject = await sampleStay(ctx, locale, now);
	if (!subject) return null;
	const content = await stayContent(ctx, message, subject, { locale, link: null, more: true });
	return await writeEmail(ctx, to, { ...content, subject: `[Test] ${content.subject}` });
}
