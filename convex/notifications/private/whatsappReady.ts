import type { QueryCtx } from '../../_generated/server';
import { settingsRow } from './settingsRow';
import { whatsappKeys, whatsappSetup } from './whatsapp/setup';

/** Whether booking updates go out on WhatsApp now: set up, sending started, and the owner turned WhatsApp on. */
export async function whatsappReady(ctx: Pick<QueryCtx, 'db'>): Promise<boolean> {
	if (!whatsappKeys().ok) return false;
	const settings = await settingsRow(ctx);
	return settings?.on === true && settings.config.allowed.whatsapp && (await whatsappSetup(ctx)).ok;
}
