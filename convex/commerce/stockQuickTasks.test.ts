// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { emptyStockRoles } from './private/stockAccess';
import { writeStockMovement } from './private/stockLedger';

const modules = import.meta.glob('/convex/**/*.ts');
const stock = api.commerce.stock;
const paginationOpts = { numItems: 25, cursor: null };

async function fixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const lead = t.withIdentity({ email: 'lead@example.com', emailVerified: true, tokenIdentifier: 'lead' });
  const receiver = t.withIdentity({ email: 'receiver@example.com', emailVerified: true, tokenIdentifier: 'receiver' });
  const { branchId, otherBranchId, leadId, receiverId } = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const otherBranchId = await seedTestBranch(ctx, 'other');
    const grant = (name: string, role: 'manager' | 'cashier') => ctx.db.insert('staffGrants', {
      role, branchIds: [branchId], email: `${name}@example.com`, tokenIdentifier: name, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    });
    return { branchId, otherBranchId, leadId: await grant('lead', 'manager'), receiverId: await grant('receiver', 'cashier') };
  });
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: leadId, roles: { ...emptyStockRoles, lead: true, receiver: true }, expectedRevision: 0 });
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: receiverId, roles: { ...emptyStockRoles, receiver: true }, expectedRevision: 0 });
  const productId = await lead.mutation(stock.saveProduct, {
    branchId, name: 'Linen robe', vatProfile: 'standard', variants: [{ label: 'Medium', sku: 'ROBE-M', price: 74_900 }],
  });
  const variantId = (await lead.query(stock.getProduct, { branchId, productId }))!.variants[0]._id;
  return { t, lead, receiver, branchId, otherBranchId, productId, variantId };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

const addRows = ({ t, branchId, variantId }: Fixture, rows: { actor: string; label?: string; reasonCode?: string; kind?: 'sale' | 'adjust' }[]) =>
  t.run(async ctx => {
    const ids: Id<'stockMovements'>[] = [];
    for (const [index, row] of rows.entries()) {
      ids.push(await ctx.db.insert('stockMovements', {
        branchId, variantId, kind: row.kind ?? 'sale', delta: -1, before: 9, after: 8, sourceKey: `sale:rows:${index}`,
        actor: row.actor, actorLabel: row.label, reasonCode: row.reasonCode, itemLabel: 'Linen robe · Medium', createdAt: 1_000 + index,
      }));
    }
    return ids;
  });

it('finds activity by part of a staff name or email, and never by a hidden sign-in token', async () => {
  const f = await fixture();
  const [desk, , token] = await addRows(f, [
    { actor: 'x|desk', label: 'front.desk@example.com' }, { actor: 'x|spa', label: 'spa@example.com' }, { actor: 'https://clerk.example.com|user_front' },
  ]);
  const search = (actor: string) => f.lead.query(stock.listActivity, { branchId: f.branchId, actor, paginationOpts });
  expect((await search('front')).page.map(row => row._id)).toEqual([desk]);
  expect((await search(' DESK@ ')).page.map(row => row._id)).toEqual([desk]);
  expect((await search('user_front')).page).toEqual([]);
  expect((await search('')).page.map(row => row._id)).toContain(token);
});

it('looks past the first page of rows for a staff, reason or item and type match, a bounded number of rows at a time', async () => {
  const f = await fixture();
  // Newest first: 150 sales by the spa, then one old adjustment by the desk.
  await addRows(f, [
    { actor: 'x|desk', label: 'desk@example.com', reasonCode: 'damaged', kind: 'adjust' },
    ...Array.from({ length: 150 }, () => ({ actor: 'x|spa', label: 'spa@example.com' })),
  ]);
  for (const filter of [{ actor: 'desk' }, { reasonCode: 'damaged' }, { variantId: f.variantId, kind: 'adjust' as const }]) {
    const first = await f.lead.query(stock.listActivity, { branchId: f.branchId, ...filter, paginationOpts });
    expect(first).toMatchObject({ page: [], isDone: false });
    const second = await f.lead.query(stock.listActivity, { branchId: f.branchId, ...filter, paginationOpts: { numItems: 25, cursor: first.continueCursor } });
    expect(second.page).toMatchObject([{ kind: 'adjust', actorLabel: 'desk@example.com' }]);
  }
  const spa = await f.lead.query(stock.listActivity, { branchId: f.branchId, actor: 'spa', paginationOpts });
  expect(spa.page).toHaveLength(25);
  const next = await f.lead.query(stock.listActivity, { branchId: f.branchId, actor: 'spa', paginationOpts: { numItems: 25, cursor: spa.continueCursor } });
  expect(new Set([...spa.page, ...next.page].map(row => row._id)).size).toBe(50);
});

it('tells only stock leads how many units a row can still put back', async () => {
  const f = await fixture();
  const { branchId, variantId } = f;
  const operationId = await f.lead.mutation(stock.postOperation, {
    branchId, kind: 'opening', operationKey: 'opening', lines: [{ variantId, quantity: 9, expectedRevision: 0 }],
  });
  const { lines: [{ movementId }] } = await f.lead.query(stock.getOperation, { branchId, operationId });
  await f.t.run(ctx => writeStockMovement(ctx, { branchId, variantId, kind: 'sale', delta: -1, sourceKey: 'sale:one:robe', actor: 'desk' }));
  const rows = async (staff: Fixture['lead']) => Object.fromEntries((await staff.query(stock.listActivity, { branchId, paginationOpts })).page.map(row => [row.kind, row.reversibleQuantity]));
  expect(await rows(f.lead)).toEqual({ opening: 9, sale: undefined });
  expect(await rows(f.receiver)).toEqual({ opening: undefined, sale: undefined });
  await f.lead.mutation(stock.postCorrection, { branchId, movementId, quantity: 3, expectedRevision: 2, reason: 'Miscounted', operationKey: 'fix' });
  expect(await rows(f.lead)).toEqual({ correction: undefined, opening: 6, sale: undefined });
  await expect(f.receiver.mutation(stock.postCorrection, { branchId, movementId, quantity: 1, expectedRevision: 3, reason: 'No', operationKey: 'refused' }))
    .rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
});

const archive = (f: Fixture, extra: { onlyUnused?: boolean } = {}) =>
  f.lead.mutation(stock.archiveProduct, { branchId: f.branchId, productId: f.productId, expectedRevision: 1, ...extra });
const impact = (f: Fixture) => f.lead.query(stock.productArchiveImpact, { branchId: f.branchId, productId: f.productId });

it('archives an unused product without asking and restores it on Undo', async () => {
  const f = await fixture();
  await expect(impact(f)).resolves.toMatchObject({ inUse: false, hasStock: false, hasReservations: false, openOrders: 0 });
  await archive(f, { onlyUnused: true });
  await f.lead.mutation(stock.restoreProduct, { branchId: f.branchId, productId: f.productId, expectedRevision: 2 });
  expect(await f.t.run(ctx => ctx.db.get(f.productId))).toMatchObject({ status: 'active', revision: 3 });
});

const uses: Record<string, (f: Fixture) => Promise<unknown>> = {
  'stock at this branch': f => f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.branchId, variantId: f.variantId, kind: 'opening', delta: 2, sourceKey: 'late', actor: 'lead',
  })),
  'stock below zero': f => f.t.run(ctx => ctx.db.insert('stockLevels', { branchId: f.branchId, productId: f.productId, variantId: f.variantId, onHand: -1, revision: 1 })),
  'stock at another branch': f => f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.otherBranchId, variantId: f.variantId, kind: 'opening', delta: 2, sourceKey: 'late', actor: 'lead',
  })),
  'a hold': f => f.t.run(async ctx => {
    const place = { branchId: f.branchId, variantId: f.variantId };
    await ctx.db.insert('stockLevels', { ...place, productId: f.productId, onHand: 0, revision: 1 });
    await ctx.db.insert('stockReservations', { ...place, sourceKey: 'hold', quantity: 1, expiresAt: Date.now() + 1000, allocations: [], state: 'active', actor: 'desk', createdAt: 1 });
  }),
  'an open order at another branch': f => f.t.run(async ctx => {
    const supplierId = await ctx.db.insert('suppliers', { name: 'Coastal Supply', nameKey: 'coastal supply', status: 'active', revision: 1, createdAt: 1, updatedAt: 1 });
    const orderId = await ctx.db.insert('purchaseOrders', {
      branchId: f.otherBranchId, reference: 'PO-1', referenceCode: 'PO-1', status: 'ordered', phase: 'open', supplierId, supplier: { name: 'Coastal Supply' },
      issuedRevision: 1, revision: 2, lineCount: 1, openLineCount: 1, orderedUnits: 4, acceptedUnits: 0, dueUnits: 4, totalCost: 400,
      createdByKey: 'lead', createdByLabel: 'lead@example.com', issuedAt: 1, createdAt: 1, updatedAt: 1,
    });
    await ctx.db.insert('purchaseOrderLines', {
      orderId, branchId: f.otherBranchId, variantId: f.variantId, item: { productName: 'Linen robe', variantLabel: 'Medium' },
      ordered: 4, cancelled: 0, accepted: 0, rejected: 0, acceptedValue: 0, corrected: 0, returned: 0, unitCost: 100, open: true, sort: 0,
    });
  }),
  'units on the way between branches': f => f.t.run(async ctx => {
    const transferId = await ctx.db.insert('stockTransfers', { originId: f.branchId, destinationId: f.otherBranchId, sourceKey: 'move', state: 'inTransit', createdBy: 'lead', createdAt: 1 });
    await ctx.db.insert('stockTransferLines', { transferId, variantId: f.variantId, quantity: 1, received: 0, allocations: [], receivedLots: [] });
  }),
};

it.each(Object.keys(uses))('asks first, and refuses a quiet archive, when the product has %s', async name => {
  const f = await fixture();
  // The screen saw an unused product; this arrives before its archive reaches the server.
  await expect(impact(f)).resolves.toMatchObject({ inUse: false });
  await uses[name](f);
  await expect(archive(f, { onlyUnused: true })).rejects.toMatchObject({ data: { code: 'STOCK_PRODUCT_IN_USE' } });
  expect(await f.t.run(ctx => ctx.db.get(f.productId))).toMatchObject({ status: 'active', revision: 1 });
  await expect(impact(f)).resolves.toMatchObject({ inUse: true });
  // Confirmed in the dialog, it archives as before.
  await archive(f);
  expect(await f.t.run(ctx => ctx.db.get(f.productId))).toMatchObject({ status: 'archived' });
});

it('keeps archiving to product editors', async () => {
  const f = await fixture();
  await expect(f.receiver.mutation(stock.archiveProduct, { branchId: f.branchId, productId: f.productId, expectedRevision: 1, onlyUnused: true })).rejects.toThrow();
  expect(await f.t.run(ctx => ctx.db.get(f.productId))).toMatchObject({ status: 'active' });
});
