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
import { chosen, isChosen, mayAnswer, mayApprove, recipient, type Recipient } from './people';
import { isTheirs, staffChange } from './work';

export type StaffEvent =
	/** `wait`: as in `notifyStay`. */
	| { type: 'stay'; bookingId: Id<'bookings'>; wait?: number }
	| { type: 'appointment'; appointmentId: Id<'appointments'>; before: Doc<'appointments'> | null }
	| { type: 'help'; conversationId: Id<'conversations'> }
	| { type: 'transfer'; checkId: Id<'guestTransferChecks'> }
	| { type: 'approval'; requestId: Id<'staffApprovalRequests'> };

type Message = 'newb' | 'help' | 'transfer' | 'approval' | 'smoved' | 'tomorrow' | 'monthend' | 'paysent';

/** The settings while staff may hear of anything; null when sending is off. */
export async function staffConfig(ctx: Pick<QueryCtx, 'db'>) {
	const row = maintenancePaused() ? null : await settingsRow(ctx);
	return row?.on ? { config: configFrom(row.config, BOOKING_RULE_DEFAULTS), since: row.since } : null;
}

/** Whether the owner allows this app for this message, and it can reach this person on it. */
export function canUse(config: NotificationConfig, message: MessageId, one: Recipient, app: 'line' | 'email') {
	const plan = config.messages[message].plan ?? config.usual.staff;
	if (!config.allowed[app] || plan.use[app] === 'never') return false;
	return app === 'line'
		? one.line !== undefined && resolveLineAccount(one.line.accountId, runtimeEnv()).ok
		: one.email !== undefined && Boolean(readEnv('RESEND_API_KEY') && readEnv('EMAIL_FROM'));
}

export const canReach = (config: NotificationConfig, message: MessageId, one: Recipient) => canUse(config, message, one, 'line') || canUse(config, message, one, 'email');

type Given = { subject: string; key: string; message: Message; about: StaffAbout; locale: Recipient['locale']; last: number; wait?: number };

/** One message for one person; the key keeps the same event from making a second. */
export async function makeStaffJob(ctx: MutationCtx, { subject, key, message, about, locale, last, wait = 0 }: Given, now: number) {
	const full = `${message}:${key}:${about.to}`;
	if (await ctx.db.query('notificationJobs').withIndex('by_key', (q) => q.eq('key', full)).first()) return;
	const jobId = await ctx.db.insert('notificationJobs', {
		key: full, message, audience: 'staff', subjectType: 'day', subjectId: subject, version: key,
		// No hours between two messages to staff: each is its own.
		person: `staff:${full}`, locale, due: now + wait, last, state: 'due', tries: [], nextAt: now + wait, createdAt: now, staff: about,
	});
	await ctx.scheduler.runAfter(wait, internal.notifications.run.step, { jobId });
}

export const subjectJobs = (ctx: Pick<QueryCtx, 'db'>, subject: string) =>
	ctx.db.query('notificationJobs').withIndex('by_subjectType_and_subjectId', (q) => q.eq('subjectType', 'day').eq('subjectId', subject)).take(200);

/**
 * What became of telling someone who stands for the owner's inbox about this stay: they have it, it is on its
 * way, or (null) nobody has it, and the booking offers the owner's email.
 */
export async function staffTold(ctx: Pick<QueryCtx, 'db'>, bookingId: Id<'bookings'>): Promise<'sent' | 'coming' | null> {
	const theirs = (await subjectJobs(ctx, bookingId)).filter((job) => job.message === 'newb' && job.staff?.standsIn);
	if (theirs.some((job) => job.state === 'sent')) return 'sent';
	return theirs.some((job) => job.state === 'due' || job.state === 'trying' || job.state === 'held') ? 'coming' : null;
}

/** The people who can be told this message now. */
async function audience(ctx: MutationCtx, config: NotificationConfig, message: Message) {
	const setting = config.messages[message];
	return setting.on ? (await chosen(ctx, setting.people)).filter((one) => canReach(config, message, one)) : [];
}

/**
 * Tells the chosen people of a new stay; true when that replaces the owner's email. A person whose own address
 * is the owner's inbox never gets a staff email: theirs is the owner's usual one, with its retries and "Send
 * again". LINE goes first when they have it, and the usual email only when LINE didn't get there (fallback.ts).
 */
async function stayBooked(ctx: MutationCtx, config: NotificationConfig, { bookingId, wait }: Extract<StaffEvent, { type: 'stay' }>, now: number) {
	const stay = await ctx.db.get(bookingId), setting = config.messages.newb;
	if (!stay || !setting.on) return false;
	const address = normalizeEmail(ownerNotificationEmail(await getEffectiveSettings(ctx)) ?? '');
	const isInbox = (one: Recipient) => one.email !== undefined && normalizeEmail(one.email) === address;
	const people = await chosen(ctx, setting.people);
	const emailAlways = config.allowed.email && (setting.plan ?? config.usual.staff).use.email === 'every';
	// The usual email goes at once: then nobody else stands in for it.
	const atOnce = people.some((one) => isInbox(one) && (emailAlways || !canUse(config, 'newb', one, 'line')));
	let replaces = false;
	for (const one of people) {
		const inbox = isInbox(one);
		if (!canUse(config, 'newb', one, 'line') && (inbox || !canUse(config, 'newb', one, 'email'))) continue;
		const standsIn = !atOnce && (one.owner || inbox);
		replaces ||= standsIn;
		await makeStaffJob(ctx, { subject: bookingId, key: `stay:${bookingId}:${stay.revision ?? 0}`, message: 'newb', about: { to: one.ref, bookingId, standsIn, inbox }, locale: one.locale, last: now + 2 * DAY_MS, wait }, now);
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

/** A guest says the money is sent, or it still waits a day later: the chosen people who can answer it. */
async function transferWaits(ctx: MutationCtx, config: NotificationConfig, checkId: Id<'guestTransferChecks'>, now: number) {
	const check = await ctx.db.get(checkId);
	if (check?.state !== 'submitted') return false;
	let told = false;
	for (const one of await audience(ctx, config, 'transfer')) {
		if (!await mayAnswer(ctx, one.ref, check)) continue;
		told = true;
		await makeStaffJob(ctx, { subject: checkId, key: `${checkId}:${now}`, message: 'transfer', about: { to: one.ref, checkId }, locale: one.locale, last: now + DAY_MS }, now);
	}
	return told;
}

/** A cashier asks: the chosen people who may approve it, never the one who asked. */
async function approvalAsked(ctx: MutationCtx, config: NotificationConfig, requestId: Id<'staffApprovalRequests'>, now: number) {
	const request = await ctx.db.get(requestId);
	if (request?.status !== 'pending' || request.expiresAt <= now) return false;
	let told = false;
	for (const one of await audience(ctx, config, 'approval')) {
		if (!await mayApprove(ctx, one.ref, request)) continue;
		told = true;
		await makeStaffJob(ctx, { subject: requestId, key: requestId, message: 'approval', about: { to: one.ref, requestId }, locale: one.locale, last: request.expiresAt }, now);
	}
	return told;
}

export async function notifyStaff(ctx: MutationCtx, event: StaffEvent): Promise<boolean> {
	const on = await staffConfig(ctx), now = Date.now();
	if (!on) return false;
	if (event.type === 'stay') return await stayBooked(ctx, on.config, event, now);
	if (event.type === 'help') return await needsHelp(ctx, on.config, event.conversationId, now);
	if (event.type === 'transfer') return await transferWaits(ctx, on.config, event.checkId, now);
	if (event.type === 'approval') return await approvalAsked(ctx, on.config, event.requestId, now);
	return await appointmentChanged(ctx, on.config, event.appointmentId, event.before, now);
}
