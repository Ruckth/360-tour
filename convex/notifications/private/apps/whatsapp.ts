import type { Doc } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { internal } from '../../../_generated/api';
import { guestSiteBase } from '../../../bookings/model';
import { TELLS } from '../../../shared/notifications/types';
import { phoneChanged } from '../../../shared/notifications/details';
import { appointmentStay, jobAppointment, jobStay } from '../../model';
import { whatsappAddress } from '../stops';
import { textApproved } from '../whatsapp/approved';
import { whatsappKeys, whatsappSetup } from '../whatsapp/setup';
import { chooseText, fillText, hasTripLink, isTextLanguage, textByName, textName, textsFor } from '../whatsapp/template';
import type { TextId } from '../whatsapp/texts';
import type { AppAdapter } from './adapter';

/**
 * WhatsApp: a text Meta approved, with this guest's values, to a number whose owner said yes. The engine makes one
 * try; `notifications.whatsapp.send` hands it over once, whatever comes of it, and receipts tell the rest.
 */
type Job = Doc<'notificationJobs'>;

/** The number of a job's guest, if they may be written to there: with their own yes on the appointment, else the one on its stay for the same number. */
export async function guestNumber(ctx: QueryCtx, job: Job) {
	if (job.subjectType !== 'appointment') {
		const stay = await jobStay(ctx, job);
		return await whatsappAddress(ctx, stay?.guestPhone, stay?.whatsappUpdates);
	}
	const appointment = await jobAppointment(ctx, job), stay = appointment && await appointmentStay(ctx, appointment);
	const own = await whatsappAddress(ctx, appointment?.guestPhone, appointment?.whatsappUpdates);
	if (own.ok || !appointment || !stay?.whatsappUpdates || phoneChanged(stay.guestPhone, appointment.guestPhone)) return own;
	return await whatsappAddress(ctx, appointment.guestPhone, stay.whatsappUpdates);
}

/** A stay whose price is still open, or whose deposit went back, needs words and a page that only the email has. */
async function needsEmail(ctx: QueryCtx, job: Job) {
	const stay = job.message === 'confirmed' || job.message === 'changed' || job.message === 'cancelled' ? await jobStay(ctx, job) : null;
	return stay?.rangeOffer !== undefined;
}

/** How long a send may take before we stop waiting for its answer: longer than its one request. */
const SETTLE_MS = 2 * 60_000;

export const whatsapp: AppAdapter = {
	id: 'whatsapp',
	tells: TELLS.whatsapp,
	ready: async (ctx) => {
		const setup = await whatsappSetup(ctx);
		return setup.ok ? { ok: true } : { ok: false, code: setup.code };
	},
	reach: async (ctx, job) => {
		const number = await guestNumber(ctx, job);
		if (!number.ok) return number;
		const keys = whatsappKeys();
		if (!keys.ok) return keys;
		// Never English instead of the guest's own language: the next app has it.
		if (!isTextLanguage(job.locale)) return { ok: false, code: 'no_text' };
		for (const id of textsFor(job.message)) if (await textApproved(ctx, keys.account, id, job.locale)) return await needsEmail(ctx, job) ? { ok: false, code: 'no_text' } : number;
		return { ok: false, code: 'no_text' };
	},
	start: async (ctx, job, to, content) => {
		const keys = whatsappKeys(), language = content.locale, id = chooseText(job.message, content.values, content.link);
		if (!keys.ok) return { code: keys.code };
		if (!id || !isTextLanguage(language) || !await textApproved(ctx, keys.account, id, language)) return { code: 'no_text' };
		const filled = fillText(id, language, content, guestSiteBase());
		if ('code' in filled) return { code: filled.code };
		const now = Date.now();
		const sendId = await ctx.db.insert('whatsappSends', { jobId: job._id, tryIndex: job.tries.length - 1, to, text: textName(id), language, filled, state: 'queued', createdAt: now });
		await ctx.scheduler.runAfter(0, internal.notifications.whatsapp.send, { sendId });
		await ctx.scheduler.runAfter(SETTLE_MS, internal.notifications.whatsapp.settle, { sendId });
	},
	gaveLink: async (ctx, jobId, tryIndex) => {
		const sends = await ctx.db.query('whatsappSends').withIndex('by_jobId', (q) => q.eq('jobId', jobId)).order('desc').take(10);
		const text: TextId | undefined = textByName(sends.find((send) => send.tryIndex === tryIndex)?.text ?? '');
		return text !== undefined && hasTripLink(text);
	},
};
