import type { QueryCtx } from '../../_generated/server';

/** Whether booking updates can be sent on WhatsApp. Never, until the WhatsApp adapter is built (notifications part 5). */
export async function whatsappReady(ctx: QueryCtx): Promise<boolean> {
	// Part 5 asks the adapter here.
	void ctx;
	return false;
}
