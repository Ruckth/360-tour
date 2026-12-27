/**
 * Something happened that staff hear about. Called in the writing transaction; false when nobody is told
 * here, and the caller then does what it did before. Jobs are about a `day` subject, so no list about a
 * guest's messages ever holds one.
 */
import { internal } from '../../../_generated/api';
import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { readEnv, runtimeEnv } from '../../../lib/env';
import { maintenancePaused } from '../../../lib/maintenance';
import { isBooked } from '../../../shared/notifications/appointment';
import { configFrom, type MessageId, type NotificationConfig } from '../../../shared/notifications/types';
import type { StaffAbout } from '../../../shared/notifications/staff';
import { BOOKING_RULE_DEFAULTS } from '../../../shared/siteSettings';
import { ownerNotificationEmail } from '../../../lib/email';
import { getEffectiveSettings } from '../../../settings/model';
import { normalizeEmail } from '../../../shared/validation';
import { resolveLineAccount } from '../../../shared/socialAccounts';
import { DAY_MS } from '../../../shared/time';
import { settingsRow } from '../settingsRow';
import { chosen, isChosen, recipient, type Recipient } from './people';
import { isTheirs, staffChange } from './work';

export type StaffEvent =
	| { type: 'stay'; bookingId: Id<'bookings'> }
	| { type: 'appointment'; appointmentId: Id<'appointments'>; before: Doc<'appointments'> | null }
	| { type: 'help'; conversationId: Id<'conversations'> };

type Message = 'newb' | 'help' | 'smoved' | 'tomorrow';

/** The settings while staff may hear of anything; null when sending is off. */
export async function staffConfig(ctx: Pick<QueryCtx, 'db'>) {
	const row = maintenancePaused() ? null : await settingsRow(ctx);
	return row?.on ? { config: configFrom(row.config, BOOKING_RULE_DEFAULTS), since: row.since } : null;
}

/** Whether some app the owner allows can reach this person with this message. */
export function canReach(config: NotificationConfig, message: MessageId, one: Recipient) {
	const plan = config.messages[message].plan ?? config.usual.staff, uses = (app: 'line' | 'email') => config.allowed[app] && plan.use[app] !== 'never';
	return (uses('line') && one.line !== undefined && resolveLineAccount(one.line.accountId, runtimeEnv()).ok)
		|| (uses('email') && one.email !== undefined && Boolean(readEnv('RESEND_API_KEY') && readEnv('EMAIL_FROM')));
}

type Given = { subject: string; key: string; message: Message; about: StaffAbout; locale: Recipient['locale']; last: number };

/** One message for one person; the key keeps the same event from making a second. */
export async function makeStaffJob(ctx: MutationCtx, { subject, key, message, about, locale, last }: Given, now: number) {
	const full = `${message}:${key}:${about.to}`;
	if (await ctx.db.query('notificationJobs').withIndex('by_key', (q) => q.eq('key', full)).first()) return;
	const jobId = await ctx.db.insert('notificationJobs', {
		key: full, message, audience: 'staff', subjectType: 'day', subjectId: subject, version: key,
		// No hours between two messages to staff: each is its own.
		person: `staff:${full}`, locale, due: now, last, state: 'due', tries: [], nextAt: now, createdAt: now, staff: about,
	});
	await ctx.scheduler.runAfter(0, internal.notifications.run.step, { jobId });
}

const subjectJobs = (ctx: Pick<QueryCtx, 'db'>, subject: string) =>
	ctx.db.query('notificationJobs').withIndex('by_subjectType_and_subjectId', (q) => q.eq('subjectType', 'day').eq('subjectId', subject)).take(200);

/** Whether someone who stands for the owner's inbox was told of this stay (or is about to be), instead of its email. */
export async function staffTold(ctx: Pick<QueryCtx, 'db'>, bookingId: Id<'bookings'>) {
	return (await subjectJobs(ctx, bookingId)).some((job) => job.message === 'newb' && job.staff?.standsIn);
}

/** The people who can be told this message now. */
async function audience(ctx: MutationCtx, config: NotificationConfig, message: Message) {
	const setting = config.messages[message];
	return setting.on ? (await chosen(ctx, setting.people)).filter((one) => canReach(config, message, one)) : [];
}

async function stayBooked(ctx: MutationCtx, config: NotificationConfig, bookingId: Id<'bookings'>, now: number) {
	const stay = await ctx.db.get(bookingId), people = stay ? await audience(ctx, config, 'newb') : [];
	const address = normalizeEmail(ownerNotificationEmail(await getEffectiveSettings(ctx)) ?? '');
	let replaces = false;
	for (const one of people) {
		const inbox = one.email !== undefined && normalizeEmail(one.email) === address;
		const standsIn = one.owner || inbox;
		replaces ||= standsIn;
		await makeStaffJob(ctx, { subject: bookingId, key: `stay:${bookingId}:${stay!.revision ?? 0}`, message: 'newb', about: { to: one.ref, bookingId, standsIn, inbox }, locale: one.locale, last: now + 2 * DAY_MS }, now);
	}
	return replaces;
}

/** Tells the therapists concerned what changed for them. Changes before they heard are told as one. */
async function therapists(ctx: MutationCtx, config: NotificationConfig, appointment: Doc<'appointments'>, before: Doc<'appointments'> | null, now: number) {
	const told = new Set<string>(), setting = config.messages.smoved, subject: string = appointment._id;
	if (!setting.on) return told;
	const jobs = await subjectJobs(ctx, subject);
	for (const staffId of new Set([...(before ? [before.staffId] : []), appointment.staffId])) {
		const known = { mine: isTheirs(before, staffId), start: before?.start ?? appointment.start, service: before?.serviceNameSnapshot ?? appointment.serviceNameSnapshot };
		if (!staffChange(known, appointment, staffId)) continue;
		const one = await recipient(ctx, `staff:${staffId}`);
		if (!one || !isChosen(one, setting.people) || !canReach(config, 'smoved', one)) continue;
		told.add(one.ref);
		// What waits was written against what they knew then: it stays, and says how things are when it goes.
		const waiting = jobs.find((job) => job.message === 'smoved' && job.staff?.staffId === staffId && job.staff.to === one.ref && job.state === 'due' && !job.tries.length);
		if (waiting) {
			await ctx.db.patch(waiting._id, { last: Math.max(waiting.last ?? 0, appointment.start), nextAt: now });
			await ctx.scheduler.runAfter(0, internal.notifications.run.step, { jobId: waiting._id });
			continue;
		}
		await makeStaffJob(ctx, {
			subject, key: `appointment:${appointment._id}:${staffId}:${appointment.revision ?? 0}`, message: 'smoved',
			about: { to: one.ref, appointmentId: appointment._id, staffId, known }, locale: one.locale, last: Math.max(known.start, appointment.start),
		}, now);
	}
	return told;
}

async function appointmentChanged(ctx: MutationCtx, config: NotificationConfig, id: Id<'appointments'>, before: Doc<'appointments'> | null, now: number) {
	const appointment = await ctx.db.get(id);
	// Written down after it began, over, or finished: nobody has anything to learn from it.
	if (!appointment || appointment.createdAt > appointment.start || appointment.status === 'completed') return false;
	if (Math.max(appointment.start, before?.start ?? 0) <= now) return false;
	const told = await therapists(ctx, config, appointment, before, now);
	if (!isBooked(appointment) || (before && isBooked(before)) || appointment.start <= now) return told.size > 0;
	for (const one of await audience(ctx, config, 'newb')) {
		// Their own "new for you" already says it.
		if (told.has(one.ref)) continue;
		await makeStaffJob(ctx, { subject: id, key: `appointment:${id}`, message: 'newb', about: { to: one.ref, appointmentId: id }, locale: one.locale, last: now + DAY_MS }, now);
	}
	return true;
}

/** Adds the chosen people to today's alert, which goes as it always did. */
async function needsHelp(ctx: MutationCtx, config: NotificationConfig, conversationId: Id<'conversations'>, now: number) {
	const people = await audience(ctx, config, 'help');
	for (const one of people) {
		// The shared staff LINE gets today's alert already.
		if (one.line?.lineUserId === readEnv('STAFF_LINE_USER_ID')?.trim() && !one.email) continue;
		await makeStaffJob(ctx, { subject: conversationId, key: `${conversationId}:${now}`, message: 'help', about: { to: one.ref, conversationId }, locale: one.locale, last: now + DAY_MS }, now);
	}
	return people.length > 0;
}

export async function notifyStaff(ctx: MutationCtx, event: StaffEvent): Promise<boolean> {
	const on = await staffConfig(ctx), now = Date.now();
	if (!on) return false;
	if (event.type === 'stay') return await stayBooked(ctx, on.config, event.bookingId, now);
	if (event.type === 'help') return await needsHelp(ctx, on.config, event.conversationId, now);
	return await appointmentChanged(ctx, on.config, event.appointmentId, event.before, now);
}
