/** Why a staff message must not go (any more); asked before every try. */
import type { Doc } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { isBooked } from '../../../shared/notifications/appointment';
import { configFrom, type MessageId } from '../../../shared/notifications/types';
import { BOOKING_RULE_DEFAULTS } from '../../../shared/siteSettings';
import { settingsRow } from '../settingsRow';
import { isChosen, recipient } from './people';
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

export async function staffRefusal(ctx: Pick<QueryCtx, 'db'>, job: Job, now: number): Promise<string | null> {
	const about = job.staff;
	if (!about) return 'gone';
	const one = await jobRecipient(ctx, job);
	if (!one) return 'person_gone';
	const row = await settingsRow(ctx);
	// Who is chosen does not depend on today's email days.
	const setting = configFrom(row?.config, BOOKING_RULE_DEFAULTS).messages[job.message as MessageId];
	if (!isChosen(one, setting.people)) return 'not_chosen';
	if (job.last !== undefined && now > job.last) return 'too_late';
	if (job.message === 'help') return about.conversationId && await ctx.db.get(about.conversationId) ? null : 'gone';
	if (job.message === 'tomorrow') return about.staffId && about.day && (await workOn(ctx, about.staffId, about.day)).length ? null : 'nothing';
	if (about.bookingId) {
		const stay = await ctx.db.get(about.bookingId);
		return !stay ? 'gone' : stay.status === 'confirmed' || stay.status === 'completed' ? null : 'cancelled';
	}
	const appointment = about.appointmentId ? await ctx.db.get(about.appointmentId) : null;
	if (job.message === 'newb') return !appointment ? 'gone' : isBooked(appointment) ? null : 'cancelled';
	return about.staffId && about.known && staffChange(about.known, appointment, about.staffId) ? null : 'nothing_new';
}
