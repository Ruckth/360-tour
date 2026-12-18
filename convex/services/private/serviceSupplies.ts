import { v, type Infer } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { readServiceUse, readSupplyItem, recordServiceUse, reverseServiceUse } from '../../commerce/model';
import { appointmentStockBranch } from '../../pos/model';
import { SERVICE_SUPPLY_LIMIT } from '../../shared/commerce/stock';
import { refuse } from '../../shared/refuse';

export const supplyList = v.array(v.object({ variantId: v.id('productVariants'), quantity: v.number() }));

function supplies(ctx: QueryCtx, serviceId: Id<'services'>) {
  return ctx.db.query('serviceSupplies').withIndex('by_serviceId', q => q.eq('serviceId', serviceId)).take(SERVICE_SUPPLY_LIMIT);
}

export async function editorSupplies(ctx: QueryCtx, serviceId: Id<'services'>) {
  const service = await ctx.db.get(serviceId);
  if (!service) refuse('not_found', 'Service not found');
  const rows = await supplies(ctx, serviceId);
  return {
    revision: service.revision ?? 0,
    lines: await Promise.all(rows.map(async ({ variantId, quantity }) => ({
      variantId, quantity, ...await readSupplyItem(ctx, variantId),
    }))),
  };
}

/** Part of the service's own revision-checked save. Omitting the list leaves it alone. */
export async function replaceSupplies(ctx: MutationCtx, serviceId: Id<'services'>, lines: Infer<typeof supplyList>, actor: string) {
  if (lines.length > SERVICE_SUPPLY_LIMIT) refuse('refused', `Choose at most ${SERVICE_SUPPLY_LIMIT} supplies.`);
  const previous = await supplies(ctx, serviceId);
  const seen = new Set<Id<'productVariants'>>();
  for (const { variantId, quantity } of lines) {
    if (!Number.isSafeInteger(quantity) || quantity < 1) refuse('refused', 'Enter a positive whole quantity.');
    if (seen.has(variantId)) refuse('refused', 'List each stock item only once.');
    seen.add(variantId);
    // An item that has since gone inactive may stay, unchanged.
    const unchanged = previous.some(row => row.variantId === variantId && row.quantity === quantity);
    if (!unchanged && !(await readSupplyItem(ctx, variantId)).active) refuse('refused', 'Choose an active stock item.');
  }
  const before = previous.map(({ variantId, quantity }) => ({ variantId, quantity }));
  if (JSON.stringify(before) === JSON.stringify(lines)) return;
  for (const row of previous) await ctx.db.delete(row._id);
  for (const line of lines) await ctx.db.insert('serviceSupplies', { serviceId, ...line });
  await appendRecordHistory(ctx, { entityType: 'service', entityId: serviceId, actor, kind: 'supplies',
    before: { supplies: before }, after: { supplies: lines } });
}

function serviceUse(ctx: QueryCtx, appointmentId: Id<'appointments'>) {
  return ctx.db.query('appointmentSupplyUses').withIndex('by_appointmentId', q => q.eq('appointmentId', appointmentId)).unique();
}

/** Empty until the visit is completed with supplies at a stock branch. */
export async function usedSupplies(ctx: QueryCtx, appointmentId: Id<'appointments'>) {
  const use = await serviceUse(ctx, appointmentId);
  return use ? await readServiceUse(ctx, use.lines) : [];
}

/** Reopening uses the original outcomes, including shortages that posted no movement. */
export async function syncServiceUse(ctx: MutationCtx, visit: {
  appointmentId: Id<'appointments'>; confirmationCode: string; actor: string; revision: number; serviceId?: Id<'services'>;
}) {
  const { serviceId, ...use } = visit;
  const prior = await serviceUse(ctx, use.appointmentId);
  if (prior && prior.revision >= use.revision) return;
  if (prior) {
    for (const line of prior.lines) await reverseServiceUse(ctx, line, use.actor);
    await ctx.db.delete(prior._id);
  }
  const lines = serviceId ? await supplies(ctx, serviceId) : [];
  if (!lines.length) return;
  const branchId = await appointmentStockBranch(ctx, use.appointmentId);
  if (!branchId) return; // No stock branch has been provisioned yet.
  const outcomes = await recordServiceUse(ctx, { ...use, branchId }, lines);
  await ctx.db.insert('appointmentSupplyUses', { appointmentId: use.appointmentId, revision: use.revision, lines: outcomes });
}
