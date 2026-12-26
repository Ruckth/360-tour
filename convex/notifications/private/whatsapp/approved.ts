import type { QueryCtx } from '../../../_generated/server';
import { guestSiteBase } from '../../../bookings/model';
import { ourWording, textName } from './template';
import type { TextId, TextLanguage } from './texts';

/** Whether Meta approved this text in this language, word for word as it is in the app now. */
export async function textApproved(ctx: QueryCtx, account: string, id: TextId, language: TextLanguage): Promise<boolean> {
	const row = await ctx.db.query('whatsappTexts').withIndex('by_account_and_name_and_language', (q) => q.eq('account', account).eq('name', textName(id)).eq('language', language)).unique();
	return row?.state === 'approved' && row.wording === ourWording(id, language, guestSiteBase());
}
