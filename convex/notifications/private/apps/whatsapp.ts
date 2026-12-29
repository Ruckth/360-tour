import type { Doc } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { internal } from '../../../_generated/api';
import { guestSiteBase } from '../../../bookings/model';
import { TELLS } from '../../../shared/notifications/types';
import { partPaid } from '../../../shared/stayMoney';
import { appointmentStay, coveredNow, jobAppointment, jobStay } from '../../model';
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

/** The number of a job's guest, if they may be written to there: with a yes for every appointment the message lists, not only the first. */
export async function guestNumber(ctx: QueryCtx, job: Job, now = Date.now()) {
	if (job.subjectType !== 'appointment') return await whatsappAddress(ctx, await jobStay(ctx, job));
	const listed = (await coveredNow(ctx, job, now)).map((item) => item.appointment);
	const [first, ...others] = await Promise.all((listed.length ? listed : [await jobAppointment(ctx, job)])
		.map(async (appointment) => await whatsappAddress(ctx, appointment, appointment && await appointmentStay(ctx, appointment))));
	for (const other of others) {
		if (!other.ok) return other;
		if (first.ok && other.to !== first.to) return { ok: false as const, code: 'no_yes' as const };
	}
	return first;
}

/**
 * A stay whose price is still open, or whose deposit went back, needs words and a page that only the email has.
 * So does one part paid: the approved texts name no payment. A guest without an email still gets those.
 */
async function needsEmail(ctx: QueryCtx, job: Job) {
	const stay = job.message === 'confirmed' || job.message === 'changed' || job.message === 'cancelled' ? await jobStay(ctx, job) : null;
	return !!stay && (stay.rangeOffer !== undefined || (job.message !== 'cancelled' && !!stay.guestEmail && partPaid(stay) !== null));
}

/** The send of one of a job's tries. */
async function sendOf(ctx: QueryCtx, jobId: Job['_id'], tryIndex: number) {
	const sends = await ctx.db.query('whatsappSends').withIndex('by_jobId', (q) => q.eq('jobId', jobId)).order('desc').take(10);
	return sends.find((send) => send.tryIndex === tryIndex);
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
		const text: TextId | undefined = textByName((await sendOf(ctx, jobId, tryIndex))?.text ?? '');
		return text !== undefined && hasTripLink(text);
	},
	forget: async (ctx, jobId, tryIndex) => {
		const send = await sendOf(ctx, jobId, tryIndex);
		if (send?.filled) await ctx.db.patch(send._id, { filled: undefined });
	},
};
