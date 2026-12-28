import { maintenancePaused } from '../../lib/maintenance';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { App } from '../../shared/notifications/types';
import { isAppointmentNews, jobRefusal, listsRight } from '../model';
import { settingsRow } from './settingsRow';

/** Why a message must not go on this chat app after all, asked in the transaction that hands it over; null when it may. Its address is each app's own question. */
export async function handOverRefusal(ctx: QueryCtx, job: Doc<'notificationJobs'>, app: Exclude<App, 'email'>, now: number): Promise<string | null> {
	const row = maintenancePaused() ? null : await settingsRow(ctx);
	if (!row?.on || !row.config.allowed[app]) return 'off';
	if (row.paused) return 'paused';
	const refusal = await jobRefusal(ctx, job, now);
	// What happened to an appointment is never given up here: the job looks at it again and says what is true now.
	if (refusal) return isAppointmentNews(job.message) ? 'rewrite' : refusal;
	// One of several listed has changed: the message is written again without it, or with its new time.
	return await listsRight(ctx, job, now) ? null : 'rewrite';
}
