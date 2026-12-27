/** A staff job as the engine reads it: who it is for, and what it says as things are now. */
import type { Doc } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { stayDate, type EmailBlock } from '../../../bookings/model';
import { ownerNotificationEmail } from '../../../lib/email';
import { staffLink } from '../../../messaging/model';
import { getEffectiveSettings } from '../../../settings/model';
import { fromResortClock, resortClock } from '../../../shared/notifications/clock';
import { LINE_EXTERNAL_BROWSER_PARAM } from '../../../shared/lineQuota';
import { resortDateTime } from '../../../shared/time';
import { normalizeEmail } from '../../../shared/validation';
import type { About } from '../about';
import type { Content } from '../content';
import { STAFF_COPY } from './copy';
import { jobRecipient } from './refusal';
import { staffChange, workOn } from './work';

type Job = Doc<'notificationJobs'>;
type Copy = (typeof STAFF_COPY)['en'];

/** A first name only, and none at all when it could be a phone number or an address. */
function firstName(name: string, copy: Copy) {
	const first = name.trim().split(/\s+/)[0] ?? '';
	return !first || first.includes('@') || /\d.*\d.*\d/.test(name) ? copy.guest : first;
}

const clockTime = (instant: number) => new Date(resortClock(instant)).toISOString().slice(11, 16);
const dayOf = (instant: number) => new Date(resortClock(instant)).toISOString().slice(0, 10);
const moment = (instant: number, locale: 'en' | 'th') => `${stayDate(dayOf(instant), locale)} ${clockTime(instant)}`;

async function words(ctx: QueryCtx, job: Job, locale: 'en' | 'th'): Promise<{ text: string; path: string }> {
	const about = job.staff!, copy = STAFF_COPY[locale];
	if (job.message === 'help') return { text: copy.help, path: `/admin/chats?session=${about.conversationId}` };
	if (job.message === 'tomorrow') {
		const rows = await workOn(ctx, about.staffId!, about.day!);
		return { text: copy.tomorrow(rows.map((row) => `${clockTime(row.start)} ${row.serviceNameSnapshot}, ${firstName(row.guestName, copy)}`)), path: `/admin/staff/calendar?date=${about.day}` };
	}
	if (about.bookingId) {
		const stay = (await ctx.db.get(about.bookingId))!, villa = await ctx.db.get(stay.propertyId);
		return { text: copy.newStay({ guest: firstName(stay.guestName, copy), villa: villa?.name ?? '', from: stayDate(stay.checkIn, locale), to: stayDate(stay.checkOut, locale) }), path: `/admin/hotel?booking=${stay._id}` };
	}
	const appointment = about.appointmentId ? await ctx.db.get(about.appointmentId) : null;
	const path = appointment ? `/admin/staff/calendar?appointment=${appointment._id}&date=${dayOf(appointment.start)}` : '/admin/staff/calendar';
	const change = job.message === 'smoved' ? staffChange(about.known!, appointment, about.staffId!) : null;
	const known = about.known;
	// Somebody else's now: nothing about it beyond what they already knew.
	if (change === 'removed') return { text: copy.removed({ service: known!.service, time: moment(known!.start, locale) }), path: '/admin/staff/calendar' };
	if (!appointment) return { text: copy.removed({ service: known!.service, time: moment(known!.start, locale) }), path };
	const line = { service: appointment.serviceNameSnapshot, time: moment(appointment.start, locale), guest: firstName(appointment.guestName, copy) };
	if (change === 'moved') return { text: copy.moved({ ...line, from: moment(known!.start, locale) }), path };
	if (change === 'cancelled') return { text: copy.cancelled({ ...line, service: known!.service, time: moment(known!.start, locale) }), path };
	return { text: change === 'new' ? copy.new(line) : copy.newAppointment(line), path };
}

async function content(ctx: MutationCtx, job: Job, locale: 'en' | 'th'): Promise<Content> {
	const { text, path } = await words(ctx, job, locale), copy = STAFF_COPY[locale];
	// A LINE link opens in the phone's browser, where staff are signed in.
	const link = staffLink(path), line = link ? `${link}${link.includes('?') ? '&' : '?'}${LINE_EXTERNAL_BROWSER_PARAM}=1` : undefined;
	const subject = copy.subject[job.message as keyof Copy['subject']];
	const blocks: EmailBlock[] = [...text.split('\n').map((part) => ({ type: 'text' as const, text: part })), ...(link ? [{ type: 'button' as const, label: copy.open, href: link }] : [])];
	return { locale, subject, title: subject, blocks, values: { text: [text, ...(line ? [line] : [])].join('\n') }, link: null };
}

export async function aboutStaff(ctx: MutationCtx, job: Job): Promise<About | null> {
	const one = await jobRecipient(ctx, job);
	if (!one) return null;
	// Today's alert already reaches the owner's inbox.
	const owner = job.message === 'help' ? normalizeEmail(ownerNotificationEmail(await getEffectiveSettings(ctx)) ?? '') : '';
	// Nor a second email about a stay to the person who has that inbox: theirs is the owner's usual one.
	const usual = job.message === 'newb' && job.staff?.bookingId !== undefined && job.staff.inbox;
	const email = one.email && !usual && normalizeEmail(one.email) !== owner ? one.email : undefined;
	const at = job.staff?.day ? fromResortClock(Date.parse(`${job.staff.day}T00:00:00Z`)) : resortDateTime(dayOf(Date.now()), '00:00');
	return {
		person: { name: one.name, locale: one.locale, ...(email ? { email } : {}) },
		happening: { booked: resortClock(job.createdAt), start: resortClock(at), end: resortClock(at) },
		locale: () => one.locale,
		gatherUntil: async () => null, gather: async (_ctx, row) => row,
		link: async () => ({ tripGrantId: undefined, tripLink: undefined }),
		content: (ctx, row) => content(ctx, row, one.locale),
		sending: async () => {},
	};
}
