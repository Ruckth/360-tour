import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { guestSiteBase, tripLinkUrl } from '../../bookings/model';
import { getEffectiveSettings } from '../../settings/model';
import { addDaysIso } from '../../shared/dates';
import { guestPolicyFrom } from '../../shared/guestPolicy';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import { APPOINTMENT_MESSAGES, STAY_MESSAGES, type AppointmentMessage, type StayMessage } from '../../shared/notifications/types';
import { resortDateTime, resortTodayIso } from '../../shared/time';
import { writeEmail } from './apps/email';
import { appointmentContent } from './appointmentContent';
import { stayContent, type Content } from './content';
import { guestCard, lineText } from './line/guest';
import type { StaySubject } from './subjects';
import { chooseText, isTextLanguage, readAs } from './whatsapp/template';

const NIGHTS = 5;
/** A stay's message always brings the guest's own page. In a sample: one that nobody has. */
const samplePage = (locale: MessageLanguage) => { const base = guestSiteBase(); return base ? tripLinkUrl(base, locale, 'sample') : null; };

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

/** An invented appointment for one of the resort's services that isn't the airport ride: nobody's data. */
async function sampleAppointment(ctx: QueryCtx, locale: MessageLanguage, now: number) {
	const service = (await ctx.db.query('services').take(20)).find((row) => row.slug !== 'airport-transfer');
	if (!service) return null;
	const start = resortDateTime(addDaysIso(resortTodayIso(now), 7), '14:00');
	const appointment = {
		_id: '' as Doc<'appointments'>['_id'], _creationTime: now, serviceId: service._id, serviceNameSnapshot: service.name, staffNameSnapshot: 'Sample', source: 'admin',
		guestName: 'Sample Guest', guestPhone: '', start, end: start + service.durationMin * 60_000, serviceDurationMin: service.durationMin,
		price: service.price, currency: service.currency, status: 'booked', createdAt: now,
	} as Doc<'appointments'>;
	return { appointment, person: { name: appointment.guestName, locale } };
}

/** What a guest would get, with sample data, for the signed-in person to look at. */
export async function sampleEmail(ctx: QueryCtx, message: StayMessage | AppointmentMessage, locale: MessageLanguage, to: string, now = Date.now()) {
	let content: Content;
	if ((APPOINTMENT_MESSAGES as readonly string[]).includes(message)) {
		const sample = await sampleAppointment(ctx, locale, now);
		if (!sample) return null;
		content = await appointmentContent(ctx, message as AppointmentMessage, [sample.appointment], { locale, person: sample.person, settings: await getEffectiveSettings(ctx), now, link: null });
	} else {
		const subject = await sampleStay(ctx, locale, now);
		if (!subject) return null;
		content = await stayContent(ctx, message as StayMessage, subject, { locale, link: null, more: true });
	}
	return await writeEmail(ctx, to, { ...content, subject: `[Test] ${content.subject}` });
}

/** What one message would say, in one language, with invented data: its words only, for the settings screen. Null without a villa or service to show. */
export async function previewContent(ctx: QueryCtx, message: StayMessage | AppointmentMessage, locale: MessageLanguage, now = Date.now()) {
	let content;
	if ((STAY_MESSAGES as readonly string[]).includes(message)) {
		const subject = await sampleStay(ctx, locale, now);
		content = subject && await stayContent(ctx, message as StayMessage, subject, { locale, link: samplePage(locale), more: true });
	} else {
		const sample = await sampleAppointment(ctx, locale, now);
		content = sample && await appointmentContent(ctx, message as AppointmentMessage, [sample.appointment], { locale, person: sample.person, settings: await getEffectiveSettings(ctx), now, link: null });
	}
	if (!content) return null;
	const { subject, title, blocks } = content;
	const text = chooseText(message, content.values, content.link), card = guestCard(message, content);
	return {
		subject, title,
		// Links of a sample open nothing, so only their words are sent.
		blocks: blocks.map((block) => block.type === 'button' ? { type: 'button' as const, label: block.label } : block),
		/** As WhatsApp shows it; null when none of our texts says this, or not in this language. */
		whatsapp: text && isTextLanguage(locale) ? readAs(text, locale, content.values) : null,
		/** As LINE shows it: a picture card, or plain text with addresses written out. */
		line: lineText(message, content), lineCard: card && { ...card, buttons: card.buttons.map(({ label }) => label) },
	};
}
