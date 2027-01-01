/** Messages about pay: "Your pay was sent" to the person, when the owner asks for it, and the owner's word that a month or a partner run is ready. */
import { internal } from '../../../_generated/api';
import type { Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { maintenancePaused } from '../../../lib/maintenance';
import { runToPay } from '../../../marketing/model';
import { monthToClose, myPayOn, paidByTick, unpaidPeople } from '../../../services/model';
import { addDaysIso } from '../../../shared/dates';
import type { StaffAbout } from '../../../shared/notifications/staff';
import { DAY_MS, resortTodayIso } from '../../../shared/time';
import { canReach, makeStaffJob, staffConfig, subjectJobs } from './events';
import { chosen, recipient } from './people';

/** News of pay is of use for a few days. */
const LAST_MS = 3 * DAY_MS;
/** During maintenance nothing goes out: it is asked again after this long. */
const PAUSED_MS = 15 * 60_000;
/** People told in one go; the rest follow in another. */
const BATCH = 50;

type PaidTick = { month: string; paidAt: number; staffIds: Id<'staff'>[] };

/**
 * Tells each person ticked at `paidAt` that the month's pay was sent. It runs once the tick can't be undone any more;
 * one undone before then is not that tick any more, and nobody hears of it. One message for each person and month.
 */
export async function tellPaid(ctx: MutationCtx, { month, paidAt, staffIds }: PaidTick, now = Date.now()) {
	if (maintenancePaused()) {
		await ctx.scheduler.runAfter(PAUSED_MS, internal.notifications.staff.paySent, { month, paidAt, staffIds });
		return;
	}
	const on = await staffConfig(ctx);
	if (!on || !await myPayOn(ctx, now)) return;
	for (const staffId of staffIds.slice(0, BATCH)) {
		const subject = `pay:${month}:${staffId}`;
		if (!await paidByTick(ctx, { month, staffId, paidAt }) || (await subjectJobs(ctx, subject)).length) continue;
		const one = await recipient(ctx, `staff:${staffId}`);
		if (!one || !canReach(on.config, 'paysent', one)) continue;
		await makeStaffJob(ctx, { subject, key: `${month}:${staffId}`, message: 'paysent', about: { to: one.ref, staffId, month }, locale: one.locale, last: now + LAST_MS }, now);
	}
	if (staffIds.length > BATCH) await ctx.scheduler.runAfter(0, internal.notifications.staff.paySent, { month, paidAt, staffIds: staffIds.slice(BATCH) });
}

/** Who still has to be paid for a closed month and can't be told; null while nobody can be: sending is off, or My pay is. */
export async function paidUnreached(ctx: QueryCtx, month: string, now: number): Promise<Id<'staff'>[] | null> {
	const on = await staffConfig(ctx);
	if (!on || !await myPayOn(ctx, now)) return null;
	const missed: Id<'staff'>[] = [];
	for (const staffId of await unpaidPeople(ctx, month)) {
		const one = await recipient(ctx, `staff:${staffId}`);
		if (!one || !canReach(on.config, 'paysent', one)) missed.push(staffId);
	}
	return missed;
}

/** On the morning after a month or a partners' payout run ends: tells the chosen owners what waits for them, each thing once. */
export async function monthEndJobs(ctx: MutationCtx, now = Date.now()) {
	if (maintenancePaused()) {
		await ctx.scheduler.runAfter(PAUSED_MS, internal.notifications.staff.monthEnd, {});
		return;
	}
	const on = await staffConfig(ctx), setting = on?.config.messages.monthend;
	if (!on || !setting?.on) return;
	const today = resortTodayIso(now), yesterday = addDaysIso(today, -1);
	const month = today.endsWith('-01') ? await monthToClose(ctx, now) : null;
	const ready: Omit<StaffAbout, 'to'>[] = [...(month ? [{ month }] : []), ...(await runToPay(ctx, yesterday) ? [{ run: yesterday }] : [])];
	if (!ready.length) return;
	for (const one of await chosen(ctx, setting.people)) {
		if (!one.owner || !canReach(on.config, 'monthend', one)) continue;
		for (const about of ready) {
			const subject = about.month ? `month:${about.month}` : `run:${about.run}`;
			await makeStaffJob(ctx, { subject, key: subject, message: 'monthend', about: { to: one.ref, ...about }, locale: one.locale, last: now + LAST_MS }, now);
		}
	}
}
