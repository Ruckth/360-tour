import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { phoneChanged } from '../../shared/notifications/details';
import type { WhatsappRefused, WhatsappUpdates } from '../../shared/notifications/types';
import { canonicalPhone } from '../../shared/phone';
import { normalizeEmail } from '../../shared/validation';

/** Who gets nothing more on an app. Asked before every send. */
type Read = Pick<QueryCtx, 'db'>;
type Stop = Doc<'notificationStops'>;

/** A phone number as WhatsApp takes it, digits only; undefined when it can't be read as one number. */
export const whatsappNumber = (phone: string | undefined) => canonicalPhone(phone)?.replace(/\D/g, '');

/** Mobile numbers WhatsApp may write another way than the phone does: Mexico with a 1, Argentina with a 9, Brazil without its 9. */
const TWO_WAYS: [RegExp, string, string][] = [[/^521?(\d{10})$/, '52$1', '521$1'], [/^549?(\d{10})$/, '54$1', '549$1'], [/^55(\d{2})9?(\d{8})$/, '55$1$2', '55$19$2']];
/** Every way one number (digits) may be written. A stop holds for all of them, also before we ever wrote to them. */
export function spellings(number: string): string[] {
	const [pattern, ...forms] = TWO_WAYS.find(([way]) => way.test(number)) ?? [];
	return pattern ? forms.map((form) => number.replace(pattern, form)) : [number];
}

export const stopOf = (ctx: Read, app: Stop['app'], address: string) =>
	ctx.db.query('notificationStops').withIndex('by_app_and_address', (q) => q.eq('app', app).eq('address', address)).unique();

/** Notes a stop. The latest counts: news of an older one changes nothing. */
export async function recordStop(ctx: MutationCtx, app: Stop['app'], address: string, at: number, why: Stop['why']): Promise<void> {
	const before = await stopOf(ctx, app, address);
	if (!before) await ctx.db.insert('notificationStops', { app, address, at, why });
	else if (at > before.at) await ctx.db.patch(before._id, { at, why });
}

/** Ends the stop of an email address, or only one with this reason. */
export async function endEmailStop(ctx: MutationCtx, email: string, why?: Stop['why']): Promise<void> {
	const stop = await stopOf(ctx, 'email', normalizeEmail(email));
	if (stop && (!why || stop.why === why)) await ctx.db.delete(stop._id);
}

/** Whether this address can't get email: it was returned, or they called our email spam. */
export const emailStopped = async (ctx: Read, email: string) => await stopOf(ctx, 'email', normalizeEmail(email)) !== null;

/** When this number asked us to stop, if that is after the yes given for it. */
export async function stoppedSince(ctx: Read, phone: string | undefined, yes: WhatsappUpdates | undefined): Promise<number | null> {
	const number = whatsappNumber(phone), stop = number && yes ? await stopOf(ctx, 'whatsapp', number) : null;
	return stop && yes && stop.at >= yes.at ? stop.at : null;
}

type Asked = { guestPhone: string; whatsappUpdates?: WhatsappUpdates; whatsappRefused?: WhatsappRefused };
export type WhatsappAnswer = { is: 'yes'; at: number; by: string; ofStay: boolean } | { is: 'no'; at: number; by: string } | { is: 'stopped'; at: number } | { is: 'none' };

/**
 * What this guest said to booking updates on WhatsApp, as it counts now: the only place that decides it. An
 * appointment without an answer of its own goes by its stay's yes, when that is for the same number.
 */
export async function whatsappAnswer(ctx: Read, record: Asked, stay: Asked | null = null): Promise<WhatsappAnswer> {
	if (record.whatsappRefused) return { is: 'no', ...record.whatsappRefused };
	const ofStay = stay && !phoneChanged(stay.guestPhone, record.guestPhone) ? stay.whatsappUpdates : undefined;
	let stopped: number | null = null;
	for (const yes of [record.whatsappUpdates, ofStay]) {
		if (!yes) continue;
		const at = await stoppedSince(ctx, record.guestPhone, yes);
		if (at === null) return { is: 'yes', at: yes.at, by: yes.by, ofStay: yes === ofStay };
		stopped ??= at;
	}
	return stopped === null ? { is: 'none' } : { is: 'stopped', at: stopped };
}

/** The number to write to on WhatsApp: only with a yes for it that no stop followed. */
export async function whatsappAddress(ctx: Read, record: Asked | null, stay: Asked | null = null): Promise<{ ok: true; to: string } | { ok: false; code: 'no_phone' | 'no_yes' | 'guest_stopped' }> {
	const to = whatsappNumber(record?.guestPhone);
	if (!record || !to) return { ok: false, code: 'no_phone' };
	const { is } = await whatsappAnswer(ctx, record, stay);
	return is === 'yes' ? { ok: true, to } : { ok: false, code: is === 'stopped' ? 'guest_stopped' : 'no_yes' };
}
