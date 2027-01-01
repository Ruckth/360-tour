import { v } from 'convex/values';
import { adminQuery } from '../auth/model';
import { reachReader } from '../pos/model';
import { appointmentRevision } from '../shared/appointmentWindow';
import { COVER_AHEAD_MS } from '../shared/cover';
import { seenOnArg } from '../shared/customerToday';
import { refuse } from '../shared/refuse';
import { DAY_MS, resortMidnight } from '../shared/time';
import { assertValidIsoDate } from '../shared/validation';
import { askedForTheirs, needingCover, paysNow, planCover } from './private/cover';

/** A month of somebody's leave, in one list. */
const PLAN_DAYS = 31;

/**
 * Every booking from the resort's `today` on whose therapist is away, soonest first: what the calendar, the roster and
 * Today count. `until`: the page leaves it out from then on (shared/cover), so nothing is asked again as time goes by.
 */
export const needsCover = adminQuery({
	args: { today: v.string() },
	handler: async (ctx, { today }) => {
		assertValidIsoDate(today, 'Day');
		const from = resortMidnight(today), { rows, more } = await needingCover(ctx, { from, to: from + COVER_AHEAD_MS, now: from });
		return { rows: rows.map(({ visit: { _id, staffId, start }, until }) => ({ appointmentId: _id, staffId, start, until })), more };
	},
});

/**
 * The same bookings between these days, with who can take each over: `gives` is what one press saves (giveToOthers),
 * `could` who else is free at that time. `asked`: the guest asked for the therapist they have, so somebody asks them
 * first; their phone is for whoever may see it. `paying`: online, now.
 */
export const coverPlan = adminQuery({
	args: { from: v.string(), to: v.string(), staffIds: v.optional(v.array(v.id('staff'))), ...seenOnArg },
	handler: async (ctx, { from, to, staffIds }) => {
		assertValidIsoDate(from, 'Day');
		assertValidIsoDate(to, 'Day');
		const [first, last] = [resortMidnight(from), resortMidnight(to) + DAY_MS];
		if (last <= first || last - first > PLAN_DAYS * DAY_MS) refuse('refused', `Choose at most ${PLAN_DAYS} days`);
		// eslint-disable-next-line convex-queries/no-clock -- availability: what is over needs nobody, and an online payment that is running holds its therapist
		const now = Date.now();
		const { rows, more } = await needingCover(ctx, { from: first, to: last, now, staffIds }), plan = await planCover(ctx, rows.map(row => row.visit), now);
		const reach = reachReader(ctx, ctx.operationsAccess);
		return {
			more: more || rows.length > plan.size,
			rows: await Promise.all(rows.filter(({ visit }) => plan.has(visit._id)).map(async ({ visit, until }) => ({
				appointmentId: visit._id, revision: appointmentRevision(visit), staffId: visit.staffId, start: visit.start, until,
				guestName: visit.guestName, service: visit.serviceNameSnapshot, minutes: (visit.end - visit.start) / 60_000,
				togetherId: visit.togetherId, ...plan.get(visit._id)!, asked: askedForTheirs(visit), paying: paysNow(visit, now),
				phone: await reach.guestContact(visit) ? visit.guestPhone : undefined,
			}))),
		};
	},
});
