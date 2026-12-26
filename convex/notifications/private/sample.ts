import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { getEffectiveSettings } from '../../settings/model';
import { addDaysIso } from '../../shared/dates';
import { guestPolicyFrom } from '../../shared/guestPolicy';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import { STAY_MESSAGES, type AppointmentMessage, type StayMessage } from '../../shared/notifications/types';
import { appointmentContent } from './appointmentContent';
import { DAY_MS, resortDateTime, resortTodayIso } from '../../shared/time';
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

/** An invented appointment of one of the resort's services, a week from now. */
async function sampleAppointment(ctx: QueryCtx, now: number): Promise<Doc<'appointments'> | null> {
	const service = await ctx.db.query('services').first();
	if (!service) return null;
	const site = await getEffectiveSettings(ctx), start = resortDateTime(addDaysIso(resortTodayIso(now), 7), '14:00');
	return {
		_id: '' as Doc<'appointments'>['_id'], _creationTime: now, serviceId: service._id, serviceNameSnapshot: service.name, staffNameSnapshot: '', source: 'admin',
		guestName: 'Sample Guest', guestPhone: '', start, end: start + DAY_MS / 24, price: 150_000, currency: site.currency, status: 'confirmed', createdAt: now,
	} as unknown as Doc<'appointments'>;
}

/** What one message would say, in one language, with invented data: its words only, for the settings screen. Null without a villa or service to show. */
export async function previewContent(ctx: QueryCtx, message: StayMessage | AppointmentMessage, locale: MessageLanguage, now = Date.now()) {
	let content;
	if ((STAY_MESSAGES as readonly string[]).includes(message)) {
		const subject = await sampleStay(ctx, locale, now);
		content = subject && await stayContent(ctx, message as StayMessage, subject, { locale, link: null, more: true });
	} else {
		const appointment = await sampleAppointment(ctx, now);
		content = appointment && await appointmentContent(ctx, message as AppointmentMessage, [appointment], { locale, person: { name: appointment.guestName, locale }, settings: await getEffectiveSettings(ctx), now });
	}
	if (!content) return null;
	const { subject, title, blocks } = content;
	// Links of a sample open nothing, so only their words are sent.
	return { subject, title, blocks: blocks.map((block) => block.type === 'button' ? { type: 'button' as const, label: block.label } : block) };
}
