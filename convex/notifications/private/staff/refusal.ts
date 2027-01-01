/** Why a staff message must not go (any more); asked before every try. */
import type { Doc } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { isBooked } from '../../../shared/notifications/appointment';
import { fromResortClock, resortClock } from '../../../shared/notifications/clock';
import { contactAt, type Quiet } from '../../../shared/notifications/rules';
import { resortDateTime } from '../../../shared/time';
import { configFrom, type MessageId } from '../../../shared/notifications/types';
import { BOOKING_RULE_DEFAULTS } from '../../../shared/siteSettings';
import { settingsRow } from '../settingsRow';
import { isChosen, mayAnswer, mayApprove, recipient } from './people';
import { staffChange, workOn } from './work';

type Job = Doc<'notificationJobs'>;

/** Who the job is for, when they may still get it. */
export async function jobRecipient(ctx: Pick<QueryCtx, 'db'>, job: Job) {
	const about = job.staff;
	if (!about) return null;
	// A therapist's message is for the therapist: found through them, so leaving that work ends it.
	const one = await recipient(ctx, about.staffId ? `staff:${about.staffId}` : about.to);
	return one && one.ref === about.to ? one : null;
}

export async function staffRefusal(ctx: QueryCtx, job: Job, now: number): Promise<string | null> {
	const about = job.staff;
	if (!about) return 'gone';
	const one = await jobRecipient(ctx, job);
	if (!one) return 'person_gone';
	const row = await settingsRow(ctx);
	// Who is chosen does not depend on today's email days.
	const setting = configFrom(row?.config, BOOKING_RULE_DEFAULTS).messages[job.message as MessageId];
	// The box beside Mark paid chose them. A month or run ready to close is the owner's to hear.
	if (job.message !== 'paysent' && (!isChosen(one, setting.people) || (job.message === 'monthend' && !one.owner))) return 'not_chosen';
	if (job.last !== undefined && now > job.last) return 'too_late';
	// Whether it is still so is asked as it is written (`aboutStaff`): pay and partners have models of their own.
	if (job.message === 'paysent' || job.message === 'monthend') return null;
	if (job.message === 'help') return about.conversationId && await ctx.db.get(about.conversationId) ? null : 'gone';
	if (job.message === 'transfer') {
		const check = about.checkId ? await ctx.db.get(about.checkId) : null;
		return !check ? 'gone' : check.state !== 'submitted' ? 'answered' : await mayAnswer(ctx, about.to, check) ? null : 'person_gone';
	}
	if (job.message === 'approval') {
		const request = about.requestId ? await ctx.db.get(about.requestId) : null;
		return !request ? 'gone' : request.status !== 'pending' ? 'answered' : request.expiresAt <= now ? 'too_late' : await mayApprove(ctx, about.to, request) ? null : 'person_gone';
	}
	if (job.message === 'tomorrow') return about.staffId && about.day && (await workOn(ctx, about.staffId, about.day)).length ? null : 'nothing';
	if (about.bookingId) {
		const stay = await ctx.db.get(about.bookingId);
		return !stay ? 'gone' : stay.status === 'confirmed' || stay.status === 'completed' ? null : 'cancelled';
	}
	const appointment = about.appointmentId ? await ctx.db.get(about.appointmentId) : null;
	if (job.message === 'newb') return !appointment ? 'gone' : isBooked(appointment) ? null : 'cancelled';
	return about.staffId && about.known && staffChange(about.known, appointment, about.staffId) ? null : 'nothing_new';
}

/**
 * Whether waiting for the morning would bring news of a booking when its start is here or past: then it goes
 * at once, at night too. Of the old and the new start, the earlier one still to come counts.
 */
export async function cannotWait(ctx: Pick<QueryCtx, 'db'>, job: Job, { quiet, checkInTime }: { quiet: Quiet; checkInTime: string }, now: number) {
	const about = job.staff;
	// “Your work tomorrow” is made only for a time in the daytime, soon after it: a tick that runs just into the
	// night doesn't lose it, and by morning it would be about today.
	if (job.message === 'tomorrow') return true;
	if (!about || (job.message !== 'newb' && job.message !== 'smoved')) return false;
	const stay = about.bookingId ? await ctx.db.get(about.bookingId) : null;
	const appointment = about.appointmentId ? await ctx.db.get(about.appointmentId) : null;
	const starts = [...(stay ? [resortDateTime(stay.checkIn, checkInTime)] : []), ...(appointment ? [appointment.start] : []), ...(about.known ? [about.known.start] : [])];
	if (!starts.length) return false;
	const toCome = starts.filter((start) => start > now);
	return !toCome.length || fromResortClock(contactAt(resortClock(now), quiet)) >= Math.min(...toCome);
}
