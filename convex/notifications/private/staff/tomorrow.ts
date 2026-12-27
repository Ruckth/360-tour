/** "Your work tomorrow": at the set time, to each chosen therapist who works and has somebody booked. */
import type { MutationCtx } from '../../../_generated/server';
import { addDaysIso } from '../../../shared/dates';
import { isQuiet } from '../../../shared/notifications/rules';
import { resortClock } from '../../../shared/notifications/clock';
import { resortDateTime, resortMidnight, resortTodayIso, DAY_MS } from '../../../shared/time';
import { canReach, makeStaffJob, staffConfig } from './events';
import { chosen } from './people';
import { workOn } from './work';

const HOUR_MS = 3_600_000;

export async function tomorrowJobs(ctx: MutationCtx, now = Date.now()) {
	const on = await staffConfig(ctx), setting = on?.config.messages.tomorrow;
	if (!on || !setting?.on) return;
	const today = resortTodayIso(now), day = addDaysIso(today, 1);
	const at = setting.times?.[0]?.at;
	if (!at) return;
	const due = resortDateTime(today, at);
	// Only soon after its time: later, somebody booked meanwhile has already been told of that, and a time in the
	// night is never used.
	if (now < due || now >= due + HOUR_MS || due < on.since || isQuiet(resortClock(due), on.config.quiet)) return;
	for (const one of await chosen(ctx, setting.people, { ownWords: true })) {
		if (!one.staffId || !canReach(on.config, 'tomorrow', one) || !(await workOn(ctx, one.staffId, day)).length) continue;
		await makeStaffJob(ctx, {
			subject: `tomorrow:${day}`, key: `${day}:${one.staffId}`, message: 'tomorrow', about: { to: one.ref, staffId: one.staffId, day },
			locale: one.locale, last: resortMidnight(today) + DAY_MS,
		}, now);
	}
}
