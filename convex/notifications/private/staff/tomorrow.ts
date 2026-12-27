/** "Your work tomorrow": at the set time, to each chosen therapist who works and has somebody booked. */
import type { MutationCtx } from '../../../_generated/server';
import { addDaysIso } from '../../../shared/dates';
import { isQuiet } from '../../../shared/notifications/rules';
import { resortClock } from '../../../shared/notifications/clock';
import { resortDateTime, resortMidnight, resortTodayIso, DAY_MS } from '../../../shared/time';
import { canReach, makeStaffJob, staffConfig } from './events';
import { chosen } from './people';
import { workOn } from './work';

export async function tomorrowJobs(ctx: MutationCtx, now = Date.now()) {
	const on = await staffConfig(ctx), setting = on?.config.messages.tomorrow;
	if (!on || !setting?.on) return;
	const today = resortTodayIso(now), day = addDaysIso(today, 1);
	const at = (setting.times ?? []).map((time) => time.at ?? '18:00').sort()[0];
	if (!at) return;
	const due = resortDateTime(today, at);
	// Missed until the night: it would be read on the day itself.
	if (now < due || due < on.since || isQuiet(resortClock(now), on.config.quiet)) return;
	for (const one of await chosen(ctx, setting.people)) {
		if (!one.staffId || !canReach(on.config, 'tomorrow', one) || !(await workOn(ctx, one.staffId, day)).length) continue;
		await makeStaffJob(ctx, {
			subject: `tomorrow:${day}`, key: `${day}:${one.staffId}`, message: 'tomorrow', about: { to: one.ref, staffId: one.staffId, day },
			locale: one.locale, last: resortMidnight(today) + DAY_MS,
		}, now);
	}
}
