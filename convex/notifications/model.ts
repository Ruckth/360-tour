import type { Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { MESSAGE_LANGUAGES, type MessageLanguage } from '../shared/guestProfileOptions';
import { chatLanguage } from '../shared/notifications/details';
import { WHATSAPP_WORDING_VERSION, type WhatsappUpdates } from '../shared/notifications/types';
import { isKnownZone } from '../shared/notifications/zones';
import { whatsappReady } from './private/whatsappReady';

export { whatsappReady };

/** A yes recorded now, by `guest` or a staff email. */
export const whatsappYes = (by: string): WhatsappUpdates => ({ at: Date.now(), wording: WHATSAPP_WORDING_VERSION, by });

/**
 * The fields a new or confirmed booking takes from what the guest's client or chat told. Only what is usable
 * comes back (a known language and zone, a yes while WhatsApp is ready), so patching with it never clears one.
 * `guestLocale`, the chosen language, is each caller's own business.
 */
export async function guestDetailFields(ctx: QueryCtx, input: { noticedLocale?: string; timeZone?: string; whatsappUpdates?: boolean }) {
	const noticedLocale: MessageLanguage | undefined = MESSAGE_LANGUAGES.find((locale) => locale === input.noticedLocale);
	return {
		...(noticedLocale ? { noticedLocale } : {}),
		...(input.timeZone && isKnownZone(input.timeZone) ? { guestTimeZone: input.timeZone } : {}),
		...(input.whatsappUpdates && await whatsappReady(ctx) ? { whatsappUpdates: whatsappYes('guest') } : {}),
	};
}

/** The guest's language and zone as a chat tells them. */
export async function chatGuestDetails(ctx: QueryCtx, sessionId: Id<'conversations'>): Promise<{ locale?: MessageLanguage; timeZone?: string }> {
	const session = await ctx.db.get(sessionId);
	if (!session) return {};
	const lines = await ctx.db.query('messages')
		.withIndex('by_sessionId_and_role_and_timestamp', (q) => q.eq('sessionId', sessionId).eq('role', 'user'))
		.order('desc').take(10);
	const locale = chatLanguage({ words: lines.map((line) => line.content).join('\n'), path: session.currentPath, browserLanguage: session.browserLanguage });
	return { ...(locale ? { locale } : {}), ...(session.timeZone ? { timeZone: session.timeZone } : {}) };
}
