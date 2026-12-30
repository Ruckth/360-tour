import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { getGuestPolicy } from '../../settings/model';
import { stayOwes, stayRefusal } from '../../shared/notifications/stay';
import type { StayMessage } from '../../shared/notifications/types';
import { canonicalPhone } from '../../shared/phone';
import { DAY_MS } from '../../shared/time';
import { normalizeEmail } from '../../shared/validation';
import { scheduleStep, subjectJobs, wasTried } from '../model';
import { isErased } from './erased';
import { stayTimes, type StaySubject } from './subjects';

/**
 * A guest with several villas on the same dates gets one reminder that names them all. The first of their messages
 * to go takes the others along (`alsoStays`), and theirs end as `together`, so each booking keeps its own record and
 * none is told twice. Confirmations, changes, cancellations and money messages stay one for each booking: each has
 * its own page, link and balance.
 */
type Job = Doc<'notificationJobs'>;
type Stay = Doc<'bookings'>;

/** Reminders with nothing of one booking alone to press or pay. */
const GATHERED: readonly Job['message'][] = ['before', 'arrive', 'leave'];
/** More messages than one guest has due within two days. */
const PERSON_JOBS = 60;

const timeOf = (job: Pick<Job, 'key'>) => job.key.split(':')[3];
const contactOfStay = (stay: Stay) => `${normalizeEmail(stay.guestEmail ?? '')} ${canonicalPhone(stay.guestPhone) ?? stay.guestPhone.trim()}`;

/** Whether the message about `lead` may still speak for `other`: live, same contact and dates and times, and on arrival nothing left to pay on either. */
async function speaksFor(ctx: QueryCtx, job: Job, { stay, times }: StaySubject, other: Stay | null): Promise<boolean> {
	if (!other || other._id === stay._id || other.checkIn !== stay.checkIn || other.checkOut !== stay.checkOut || contactOfStay(other) !== contactOfStay(stay)) return false;
	if (stayRefusal(job.message as StayMessage, job.version, other) || await isErased(ctx, other)) return false;
	if (job.message === 'arrive' && (stayOwes(stay) > 0 || stayOwes(other) > 0)) return false;
	const theirs = stayTimes(other, await getGuestPolicy(ctx));
	return theirs.checkInLocal === times.checkInLocal && theirs.checkOutLocal === times.checkOutLocal;
}

/** Just before the first app is asked: takes along the same reminder, still unsent, of the guest's other stays. */
export async function gatherStays(ctx: MutationCtx, job: Job, subject: StaySubject, now: number): Promise<Job> {
	if (!GATHERED.includes(job.message) || job.alsoStays || wasTried(job)) return job;
	const near = await ctx.db.query('notificationJobs').withIndex('by_person_and_due', (q) => q.eq('person', job.person).gte('due', job.due - DAY_MS).lte('due', job.due + DAY_MS)).take(PERSON_JOBS);
	const also: Stay['_id'][] = [];
	for (const other of near) {
		if (other._id === job._id || other.message !== job.message || other.subjectType !== 'stay' || other.version !== job.version || other.locale !== job.locale) continue;
		if (other.state !== 'due' || other.alsoStays || wasTried(other) || timeOf(other) !== timeOf(job)) continue;
		const stay = ctx.db.normalizeId('bookings', other.subjectId);
		if (!stay || !await speaksFor(ctx, job, subject, await ctx.db.get(stay))) continue;
		await ctx.db.patch(other._id, { state: 'skipped', reason: 'together', carrier: job._id, nextAt: now });
		also.push(stay);
	}
	if (!also.length) return job;
	await ctx.db.patch(job._id, { alsoStays: also });
	return { ...job, alsoStays: also };
}

/** Those the message still speaks for, as they are when it is written. */
export async function alsoStays(ctx: QueryCtx, job: Job, subject: StaySubject): Promise<Stay[]> {
	const stays: Stay[] = [];
	for (const id of job.alsoStays ?? []) {
		const stay = await ctx.db.get(id);
		if (stay && await speaksFor(ctx, job, subject, stay)) stays.push(stay);
	}
	return stays;
}

/** The message that was to speak for other stays never went: theirs are due again, each on its own. */
export async function reopenStays(ctx: MutationCtx, job: Job, now: number): Promise<void> {
	for (const id of job.alsoStays ?? []) {
		const theirs = (await subjectJobs(ctx, 'stay', id)).find((other) => other.reason === 'together' && other.carrier === job._id);
		if (!theirs) continue;
		await ctx.db.patch(theirs._id, { state: 'due', reason: undefined, carrier: undefined, due: now, nextAt: now });
		await scheduleStep(ctx, theirs._id, now, now);
	}
	if (job.alsoStays) await ctx.db.patch(job._id, { alsoStays: undefined });
}
