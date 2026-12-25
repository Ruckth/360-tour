import type { StaffActor } from '../../auth/model';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { billOwners, takesPayer } from './billPayer';
import { assertCustomerCanLink, assertNotErased } from './customerAccess';
import { customerProfiles } from './customerIds';
import { linkOrderCustomer } from './customerModel';
import { requireReach } from './customerScope';
import { memberPricesStale } from './membershipModel';
import { orderLines } from './orderLines';
import { editableOrder, refreshOrder } from './orderModel';

/**
 * As Checkout's ?customer= and linkCustomer, in the transaction that opened the bill, so what is owed
 * stays on their tab. Only a bill that is theirs alone (billPayer.takesPayer) gets them; any other, and
 * an archived customer, opens it as the calendar does.
 */
export async function putPayer(ctx: MutationCtx, orderId: Id<'orders'>, customerId: Id<'customers'>, actor: StaffActor) {
	const found = await ctx.db.get(orderId);
	const profiles = await customerProfiles(ctx, customerId);
	const kept = profiles[0];
	if (!found || !kept) return;
	// Refused, and the bill just opened with it: nothing is started for an erased profile.
	assertNotErased(kept);
	await requireReach(ctx, actor, kept._id, { created: true });
	const owners = await billOwners(ctx, found, await orderLines(ctx, orderId));
	if (kept.archivedAt !== undefined || !takesPayer(found, owners, new Set(profiles.map(profile => profile._id)))) return;
	const customer = assertCustomerCanLink(kept);
	await linkOrderCustomer(ctx, await editableOrder(ctx, orderId, actor), customer, actor.email);
	const order = await ctx.db.get(orderId);
	if (order?.promotion?.invite || await memberPricesStale(ctx, orderId)) await refreshOrder(ctx, orderId);
}
