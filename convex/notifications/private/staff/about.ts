/** A staff job as the engine reads it: who it is for, and what it says as things are now. */
import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { actorOfGrant, findStaffGrantByEmail, worksAtResort } from '../../../auth/model';
import { stayDate, type EmailBlock } from '../../../bookings/model';
import { ownerNotificationEmail } from '../../../lib/email';
import { staffLink } from '../../../messaging/model';
import { getEffectiveSettings } from '../../../settings/model';
import { resortDayOf } from '../../../shared/notifications/appointment';
import { fromResortClock, resortClock } from '../../../shared/notifications/clock';
import { LINE_EXTERNAL_BROWSER_PARAM } from '../../../shared/lineQuota';
import { bookingBalance } from '../../../shared/orderMath';
import { checkoutBalance } from '../../../shared/stayMoney';
import { resortDateTime } from '../../../shared/time';
import { serviceMinutes } from '../../../shared/appointmentWindow';
import { appointmentAddOnsMinutes } from '../../../shared/serviceAddOns';
import { opensStaffPage, STAFF_PAGES } from '../../../shared/staffPages';
import { runToPay } from '../../../marketing/model';
import { monthToClose, myPayOn } from '../../../services/model';
import { appointmentStay } from '../../model';
import { normalizeEmail } from '../../../shared/validation';
import type { About } from '../about';
import type { Content } from '../content';
import type { Recipient } from './people';
import { STAFF_COPY } from './copy';
import { jobRecipient } from './refusal';
import { staffChange, workOn } from './work';

type Job = Doc<'notificationJobs'>;
type Copy = (typeof STAFF_COPY)['en'];
/** Every linked person's own page, outside admin. */
const MY_PAY = '/my-pay';

/** A first name only, and none at all when it could be a phone number or an address. */
function firstName(name: string, copy: Copy) {
	const first = name.trim().split(/\s+/)[0] ?? '';
	return !first || first.includes('@') || /\d.*\d.*\d/.test(name) ? copy.guest : first;
}

async function helpWords(ctx: QueryCtx, conversationId: Id<'conversations'>, copy: Copy) {
	const chat = await ctx.db.get(conversationId);
	const asked = chat?.latestGuestMessageId ? await ctx.db.get(chat.latestGuestMessageId) : null;
	const name = firstName(chat?.visitorName ?? '', copy);
	return copy.help({ guest: name === copy.guest ? undefined : name, message: asked?.content });
}

/** Said in words: staff alerts carry no amount. */
function paidState(stay: Doc<'bookings'>) {
	const open = stay.rangeOffer && !stay.rangeFinal;
	if (!open && checkoutBalance(stay) === 0) return 'paid' as const;
	return bookingBalance(stay).paid > 0 ? 'part' as const : 'none' as const;
}

const clockTime = (instant: number) => new Date(resortClock(instant)).toISOString().slice(11, 16);
const moment = (instant: number, locale: 'en' | 'th') => `${stayDate(resortDayOf(instant), locale)} ${clockTime(instant)}`;

/** How long, and at which villa when the guest stays in one. */
async function detail(ctx: QueryCtx, appointment: Doc<'appointments'>, copy: Copy) {
	const stay = await appointmentStay(ctx, appointment), villa = stay ? await ctx.db.get(stay.propertyId) : null;
	return [copy.minutes(serviceMinutes(appointment) + appointmentAddOnsMinutes(appointment)), villa?.name].filter(Boolean).join(', ');
}

/**
 * Where the message's link leads for this person: the page it is about when their sign-in opens it, else their own
 * work page when they give treatments, else nowhere.
 */
async function pageFor(ctx: QueryCtx, one: Recipient, path: string, job: Job): Promise<string | null> {
	const ref = one.refs.find((item) => item.startsWith('staffGrant:')), grantId = ref ? ctx.db.normalizeId('staffGrants', ref.slice('staffGrant:'.length)) : null;
	const actor = grantId ? (await actorOfGrant(ctx, grantId))?.actor : undefined;
	if (!actor) return null;
	// Their own page; and the owner opens every page a month or run waits on.
	if (path === MY_PAY || (job.message === 'monthend' && one.owner)) return path;
	const page = STAFF_PAGES.find((item) => item.href === path.split('?')[0]);
	if (page && opensStaffPage(page, { can: actor.capabilities, companyScope: actor.companyScope, resortDesk: await worksAtResort(ctx, actor) })) return path;
	if (!one.staffId) return null;
	const appointment = job.staff?.appointmentId ? await ctx.db.get(job.staff.appointmentId) : null;
	return appointment && appointment.staffId === one.staffId && appointment.status !== 'cancelled' ? `/service-fulfillment/${appointment._id}` : '/service-fulfillment';
}

const dateWord = (date: string, locale: 'en' | 'th', parts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale === 'th' ? 'th-TH' : 'en-GB', { ...parts, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
/** "December". */
const monthWord = (month: string, locale: 'en' | 'th') => dateWord(`${month}-01`, locale, { month: 'long' });

/** Whether what it says is still so: My pay open to staff, the month still to close, the run still to pay. Every other message was asked before (`staffRefusal`). */
async function stillSo(ctx: QueryCtx, job: Job) {
	const about = job.staff!, now = Date.now();
	if (job.message === 'paysent') return await myPayOn(ctx, now);
	if (job.message !== 'monthend') return true;
	return about.run ? await runToPay(ctx, about.run) : about.month !== undefined && await monthToClose(ctx, now) === about.month;
}

async function words(ctx: QueryCtx, job: Job, locale: 'en' | 'th'): Promise<{ text: string; path: string }> {
	const about = job.staff!, copy = STAFF_COPY[locale];
	if (job.message === 'paysent') return { text: copy.paysent(monthWord(about.month!, locale)), path: MY_PAY };
	if (job.message === 'monthend') return about.run
		? { text: copy.runClosed(dateWord(about.run, locale, { day: 'numeric', month: 'long' })), path: '/admin/marketing/affiliates?tab=payouts' }
		: { text: copy.monthReady(monthWord(about.month!, locale)), path: `/admin/staff/pay?month=${about.month}` };
	if (job.message === 'help') return { text: await helpWords(ctx, about.conversationId!, copy), path: `/admin/chats?session=${about.conversationId}` };
	if (job.message === 'transfer') {
		const check = about.checkId ? await ctx.db.get(about.checkId) : null, stay = check?.bookingId ? await ctx.db.get(check.bookingId) : null;
		const villa = stay ? await ctx.db.get(stay.propertyId) : null, waited = Date.now() - (check?.submittedAt ?? Date.now());
		// Right after "sent" it is news; from the first reminder on it says how long.
		const hours = job.createdAt - (check?.submittedAt ?? job.createdAt) < 60_000 ? 0 : Math.max(1, Math.floor(waited / 3_600_000));
		return { text: copy.transfer({ guest: firstName(stay?.guestName ?? '', copy), villa: villa?.name ?? '', hours }), path: `/admin/transfers?check=${about.checkId}` };
	}
	if (job.message === 'approval') {
		const request = about.requestId ? await ctx.db.get(about.requestId) : null;
		const asker = request ? await findStaffGrantByEmail(ctx, request.requesterEmail) : null;
		return { text: copy.approval({ who: asker?.displayName?.trim() || copy.someone }), path: `/admin/today?approval=${about.requestId}` };
	}
	if (job.message === 'tomorrow') {
		const rows = await workOn(ctx, about.staffId!, about.day!);
		const lines = await Promise.all(rows.map(async (row) => `${clockTime(row.start)} ${row.serviceNameSnapshot}, ${firstName(row.guestName, copy)}, ${await detail(ctx, row, copy)}`));
		return { text: copy.tomorrow(lines), path: `/admin/staff/calendar?date=${about.day}` };
	}
	if (about.bookingId) {
		const stay = (await ctx.db.get(about.bookingId))!, villa = await ctx.db.get(stay.propertyId);
		return { text: copy.newStay({ guest: firstName(stay.guestName, copy), villa: villa?.name ?? '', from: stayDate(stay.checkIn, locale), to: stayDate(stay.checkOut, locale), guests: stay.guests, paid: paidState(stay) }), path: `/admin/hotel?booking=${stay._id}` };
	}
	const appointment = about.appointmentId ? await ctx.db.get(about.appointmentId) : null;
	const path = appointment ? `/admin/staff/calendar?appointment=${appointment._id}&date=${resortDayOf(appointment.start)}` : '/admin/staff/calendar';
	const change = job.message === 'smoved' ? staffChange(about.known!, appointment, about.staffId!) : null;
	const known = about.known;
	// Somebody else's now: nothing about it beyond what they already knew.
	if (change === 'removed') return { text: copy.removed({ service: known!.service, time: moment(known!.start, locale) }), path: '/admin/staff/calendar' };
	if (!appointment) return { text: copy.removed({ service: known!.service, time: moment(known!.start, locale) }), path };
	const more = await detail(ctx, appointment, copy), line = { service: appointment.serviceNameSnapshot, time: `${moment(appointment.start, locale)}, ${more}`, guest: firstName(appointment.guestName, copy) };
	if (change === 'moved') return { text: copy.moved({ ...line, from: moment(known!.start, locale) }), path };
	if (change === 'cancelled') return { text: copy.cancelled({ ...line, service: known!.service, time: `${moment(known!.start, locale)}, ${more}` }), path };
	return { text: change === 'new' ? copy.new(line) : copy.newAppointment(line), path };
}

async function content(ctx: MutationCtx, job: Job, one: Recipient): Promise<Content> {
	const locale = one.locale, { text, path } = await words(ctx, job, locale), copy = STAFF_COPY[locale];
	// A LINE link opens in the phone's browser, where staff are signed in.
	const open = await pageFor(ctx, one, path, job), link = open ? staffLink(open) : null, line = link ? `${link}${link.includes('?') ? '&' : '?'}${LINE_EXTERNAL_BROWSER_PARAM}=1` : undefined;
	const subject = copy.subject[job.message as keyof Copy['subject']];
	const blocks: EmailBlock[] = [...text.split('\n').map((part) => ({ type: 'text' as const, text: part })), ...(link ? [{ type: 'button' as const, label: job.message === 'paysent' ? copy.openPay : copy.open, href: link }] : [])];
	return { locale, subject, title: subject, blocks, values: { text: [text, ...(line ? [line] : [])].join('\n') }, link: null };
}

export async function aboutStaff(ctx: MutationCtx, job: Job): Promise<About | null> {
	const one = await jobRecipient(ctx, job);
	if (!one || !await stillSo(ctx, job)) return null;
	// Today's alert already reaches the owner's inbox.
	const owner = job.message === 'help' ? normalizeEmail(ownerNotificationEmail(await getEffectiveSettings(ctx)) ?? '') : '';
	// Nor a second email about a stay to the person who has that inbox: theirs is the owner's usual one.
	const usual = job.message === 'newb' && job.staff?.bookingId !== undefined && job.staff.inbox;
	const email = one.email && !usual && normalizeEmail(one.email) !== owner ? one.email : undefined;
	const at = job.staff?.day ? fromResortClock(Date.parse(`${job.staff.day}T00:00:00Z`)) : resortDateTime(resortDayOf(Date.now()), '00:00');
	return {
		person: { name: one.name, locale: one.locale, ...(email ? { email } : {}) },
		happening: { booked: resortClock(job.createdAt), start: resortClock(at), end: resortClock(at) },
		locale: () => one.locale,
		gather: async (_ctx, row) => row,
		link: async () => ({ tripGrantId: undefined, tripLink: undefined }),
		content: (ctx, row) => content(ctx, row, one),
		sending: async () => {},
	};
}
