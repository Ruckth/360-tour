import type { QueryCtx } from '../../../_generated/server';
import { channelEnv, readEnv, runtimeEnv } from '../../../lib/env';
import { resolveWhatsAppAccount } from '../../../shared/socialAccounts';

/** Whether this deployment can send booking messages on WhatsApp. Light: every booking form asks. */
type Read = Pick<QueryCtx, 'db'>;
export type WhatsappKeys = { account: string; token: string; pathId: string };

/** The keys a send, its receipts and its texts need; a code for the first one missing. */
export function whatsappKeys(): ({ ok: true } & WhatsappKeys) | { ok: false; code: 'not_set_up' | 'bad_keys' | 'no_business_account' | 'no_webhook' } {
	const env = runtimeEnv(), sender = resolveWhatsAppAccount(undefined, env, { requireConfiguredPhoneId: true });
	if (!sender.ok) return { ok: false, code: sender.code === 'unconfigured' ? 'not_set_up' : 'bad_keys' };
	const account = env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() ?? '';
	if (!/^\d+$/.test(account)) return { ok: false, code: 'no_business_account' };
	// Without them Meta can't reach us: no STOP and no receipt would ever arrive.
	if (!(readEnv('WHATSAPP_APP_SECRET') || readEnv('META_APP_SECRET')) || !channelEnv('whatsapp', 'VERIFY_TOKEN')) return { ok: false, code: 'no_webhook' };
	return { ok: true, account, token: sender.token, pathId: sender.pathId };
}

/** How long what Meta last said about our texts counts. They are read every hour. */
const TEXTS_COUNT_MS = 48 * 60 * 60_000;
export const setupRow = (ctx: Read, account: string) => ctx.db.query('whatsappSetup').withIndex('by_account', (q) => q.eq('account', account)).unique();

/** Set up, with at least one approved text; a code for what is missing. */
export async function whatsappSetup(ctx: Read, now = Date.now()): Promise<({ ok: true } & WhatsappKeys) | { ok: false; code: string }> {
	const keys = whatsappKeys();
	if (!keys.ok) return keys;
	const row = await setupRow(ctx, keys.account);
	if (!row) return { ok: false, code: 'texts_not_sent' };
	// Asked, but Meta has not answered once: then nothing is known, which is not the same as known long ago.
	if (row.readAt === undefined) return { ok: false, code: 'texts_not_known' };
	if (now - row.readAt > TEXTS_COUNT_MS) return { ok: false, code: 'texts_not_read' };
	const approved = await ctx.db.query('whatsappTexts').withIndex('by_account_and_state', (q) => q.eq('account', keys.account).eq('state', 'approved')).first();
	return approved ? keys : { ok: false, code: 'texts_not_approved' };
}
