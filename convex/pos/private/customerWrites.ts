import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { cleanCustomer, customerValues, expectRevision } from './customerInput';
import { markCustomerValueStale } from './customerValueQueue';
import { scheduleCustomerPoints } from './loyaltyQueue';
import { assertNotErased } from './customerAccess';

type CustomerInput = { name: string; phone?: string; email?: string; notes?: string };

/** A new profile. The caller has checked that this person may add one. */
export async function createCustomerRecord(ctx: MutationCtx, input: CustomerInput, actor: string): Promise<Id<'customers'>> {
	const now = Date.now();
	const profile = cleanCustomer(input);
	const id = await ctx.db.insert('customers', { ...profile, revision: 0, createdBy: actor, createdAt: now, updatedAt: now });
	await appendRecordHistory(ctx, { entityType: 'customer', entityId: id, actor, kind: 'created', after: profile });
	// Its value row, so the directory's sorted views list the new customer too.
	await markCustomerValueStale(ctx, [id]);
	return id;
}

/**
 * Edits a profile the caller has opened for this person. Paid receipts keep the details they were issued
 * with (orders.customerSnapshot). The customer revision changes without traversing orders. Settlement
 * checks the exact revision reviewed by the cashier, so unseen profile edits require renewed review.
 */
export async function updateCustomerRecord(ctx: MutationCtx, customer: Doc<'customers'>, expectedRevision: number | undefined, input: CustomerInput, actor: string): Promise<number> {
	if (customer.mergedInto) throw new ConvexError('This profile was merged. Open the kept customer to edit it.');
	assertNotErased(customer);
	expectRevision(customer, expectedRevision);
	const next = cleanCustomer(input, customer.phone);
	const revision = customer.revision ?? 0;
	if (JSON.stringify(customerValues(next)) === JSON.stringify(customerValues(customer))) return revision;
	await ctx.db.patch(customer._id, { ...next, revision: revision + 1, updatedAt: Date.now() });
	if (next.name !== customer.name || next.emailNormalized !== customer.emailNormalized) await scheduleCustomerPoints(ctx, [customer._id]);
	await appendRecordHistory(ctx, { entityType: 'customer', entityId: customer._id, actor, kind: 'edited', before: customerValues(customer), after: customerValues(next) });
	return revision + 1;
}
