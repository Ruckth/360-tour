import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';

/** Whether this guest asked for everything about them to be erased: nothing goes to them, also before the erasing gets to this booking. */
export async function isErased(ctx: Pick<QueryCtx, 'db'>, { customerId }: Pick<Doc<'bookings'>, 'customerId'>) {
	const customer = customerId ? await ctx.db.get(customerId) : null;
	return customer?.erasingAt !== undefined || customer?.erasedAt !== undefined;
}
