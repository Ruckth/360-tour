// @vitest-environment edge-runtime
/**
 * Purchasing shortcuts: deliveries due, who may approve an order's issue, the last supplier and price of an item, and
 * accepting held goods beyond their order in one step.
 */
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { addDays } from '../shared/dates';
import { extraApprovalReason, orderApprovalReason } from '../shared/commerce/orderLimit';
import { resortTodayIso } from '../shared/time';
import { seedTestBranch } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const p = api.commerce.purchasing;
const quick = api.commerce.purchasingShortcuts;
const none = { requester: false, approver: false, buyer: false, receiver: false, lead: false };
const PEOPLE = {
  /** Every role. */
  ann: { requester: true, approver: true, buyer: true, receiver: true, lead: true },
  ben: { requester: true, approver: true, buyer: true, receiver: true, lead: true },
  buyer: { ...none, buyer: true }, buyerReceiver: { ...none, buyer: true, receiver: true }, receiver: { ...none, receiver: true }, approver: { ...none, approver: true }, lead: { ...none, lead: true },
};
type Person = keyof typeof PEOPLE;
let keySeq = 0;
const key = () => `quick-key-${++keySeq}-${Math.random().toString(36).slice(2)}`;
const page = { paginationOpts: { numItems: 25, cursor: null } };
const today = () => resortTodayIso();

async function code(promise: Promise<unknown>) {
  try { await promise; } catch (error) {
    if (error instanceof ConvexError) return (error.data as { code: string }).code;
    throw error;
  }
  throw new Error('Expected a ConvexError');
}

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const now = Date.now();
    for (const [name, roles] of Object.entries(PEOPLE)) {
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email: `${name}@example.com`, role: 'manager', tokenIdentifier: name, branchIds: [branchId], createdAt: now, updatedAt: now, updatedByEmail: 'owner@example.com',
      });
      await ctx.db.insert('stockGrants', { staffGrantId, branchId, roles, revision: 1, changedBy: 'owner', changedAt: now });
    }
    const policyId = await ctx.db.insert('stockBranchPolicies', { branchId, directOrder: true, directReceipt: true, revision: 1, changedBy: 'owner', changedAt: now });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 1 });
    const productId = await ctx.db.insert('products', {
      categoryId, name: 'Straw hat', status: 'active', vatProfile: 'standard', options: [], minPrice: 100, maxPrice: 100, variantCount: 3, sort: 1, revision: 1,
    } as never);
    const variant = (label: string) => ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label, sku: `HAT-${label}`, price: 100, status: 'active', revision: 1, productName: 'Straw hat', productStatus: 'active',
    });
    return { branchId, policyId, hat: await variant('S'), cap: await variant('M'), visor: await variant('L') };
  });
  const as = (name: Person) => t.withIdentity({ email: `${name}@example.com`, emailVerified: true, tokenIdentifier: name });
  const ann = as('ann');
  const addSupplier = async (name: string, leadTimeDays?: number) =>
    (await ann.mutation(p.addSupplier, { branchId: ids.branchId, name, leadTimeDays, operationKey: key() })).id as Id<'suppliers'>;
  const supplierId = await addSupplier('Andaman Hats');
  type Line = { variantId?: Id<'productVariants'>; quantity: number; unitCost?: number; priceTbc?: boolean; pack?: { label: string; size: number }; requestLineId?: Id<'purchaseRequestLines'> };
  async function order(lines: Line[], more: { by?: Person; issue?: boolean; supplier?: Id<'suppliers'>; expectedDate?: string; requestId?: Id<'purchaseRequests'> } = {}) {
    const who = as(more.by ?? 'ann');
    const draft = await who.mutation(p.saveOrder, {
      branchId: ids.branchId, supplierId: more.supplier ?? supplierId, expectedDate: more.expectedDate, requestId: more.requestId,
      lines: lines.map(line => ({ variantId: ids.hat, ...line })), operationKey: key(),
    });
    const orderId = draft.id as Id<'purchaseOrders'>;
    if (more.issue !== false) await who.mutation(p.issuePurchaseOrder, { orderId, expectedRevision: draft.revision!, operationKey: key() });
    return orderId;
  }
  const detail = (orderId: Id<'purchaseOrders'>, by: Person = 'ann') => as(by).query(p.order, { orderId });
  /** `accepted` units per line, in line order, with `held` hats on top. */
  async function receive(orderId: Id<'purchaseOrders'>, accepted: number[], held?: { quantity: number; variantId?: Id<'productVariants'> }) {
    const { order: row, lines } = await detail(orderId);
    return as('receiver').mutation(p.receivePurchaseOrder, {
      orderId, expectedIssuedRevision: row.issuedRevision, operationKey: key(),
      lines: lines.map((line, i) => ({ orderLineId: line._id, accepted: accepted[i] })),
      ...(held ? { held: [{ variantId: held.variantId ?? ids.hat, quantity: held.quantity, reason: 'More than we ordered' }] } : {}),
    });
  }
  const openHold = async () => (await ann.query(p.holds, { branchId: ids.branchId, status: 'open', ...page })).page[0];
  const onHand = (variantId = ids.hat) => t.run(async ctx =>
    (await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', ids.branchId)).unique())?.onHand ?? 0);
  const onOrder = async (variantId = ids.hat) => (await ann.query(p.incoming, { branchId: ids.branchId, variantIds: [variantId] }))[0].quantity;
  const setPolicy = (patch: Record<string, unknown>) => t.run(ctx => ctx.db.patch(ids.policyId, patch));
  const orders = () => t.run(ctx => ctx.db.query('purchaseOrders').collect());
  return { t, ...ids, as, ann, supplierId, addSupplier, order, detail, receive, openHold, onHand, onOrder, setPolicy, orders };
}
type Setup = Awaited<ReturnType<typeof setup>>;

// ---------- Deliveries due ----------

it('lists the deliveries due by a day, soonest first, as Today counts them', async () => {
  const { t, as, branchId, order, receive } = await setup();
  const late = await order([{ quantity: 2, unitCost: 100 }], { expectedDate: today() });
  const now = await order([{ quantity: 2, unitCost: 100 }], { expectedDate: today() });
  const done = await order([{ quantity: 2, unitCost: 100 }], { expectedDate: today() });
  await order([{ quantity: 2, unitCost: 100 }], { expectedDate: addDays(today(), 1) });
  await order([{ quantity: 2, unitCost: 100 }]);
  await order([{ quantity: 2, unitCost: 100 }], { expectedDate: today(), issue: false });
  await receive(done, [2]);
  await t.run(ctx => ctx.db.patch(late, { expectedDate: addDays(today(), -3) }));
  const due = (day: string) => as('receiver').query(p.orders, { branchId, view: { kind: 'due', today: day }, ...page });
  expect((await due(today())).page.map(row => row._id)).toEqual([late, now]);
  expect((await due(addDays(today(), 1))).page).toHaveLength(3);
  expect((await as('receiver').query(api.commerce.stockToday.summary, { branchId, today: today() })).deliveriesDue).toEqual({ count: 2, more: false });
  expect(await code(due('tomorrow'))).toBe('INVALID_DATE');
});

// ---------- Separate ordering and receiving ----------

it('says whose receipt the branch would refuse because they issued the order', async () => {
  const s = await setup();
  const orderId = await s.order([{ quantity: 4, unitCost: 100 }], { by: 'ann', expectedDate: today() });
  const due = async (by: Person) => (await s.as(by).query(p.orders, { branchId: s.branchId, view: { kind: 'due', today: today() }, ...page })).page.map(row => row.selfReceiptBlocked);
  const receive = async (by: Person) => {
    const { order, lines } = await s.detail(orderId);
    return s.as(by).mutation(p.receivePurchaseOrder, {
      orderId, expectedIssuedRevision: order.issuedRevision, operationKey: key(), lines: [{ orderLineId: lines[0]._id, accepted: 1 }],
    });
  };
  // Without the policy the issuer may receive.
  expect(await due('ann')).toEqual([false]);
  expect((await s.detail(orderId, 'ann')).selfReceiptBlocked).toBe(false);
  await s.setPolicy({ separateReceiving: true });
  expect(await due('ann')).toEqual([true]);
  expect((await s.detail(orderId, 'ann')).selfReceiptBlocked).toBe(true);
  expect(await code(receive('ann'))).toBe('SELF_RECEIPT');
  // Another receiver still sees it as theirs to post.
  expect(await due('ben')).toEqual([false]);
  expect((await s.detail(orderId, 'ben')).selfReceiptBlocked).toBe(false);
  await receive('ben');
  // Whoever issues the next revision is refused instead.
  const { order, lines } = await s.detail(orderId);
  await s.as('ben').mutation(p.amendPurchaseOrder, {
    orderId, expectedRevision: order.revision, reason: 'Supplier can send more', lines: [{ orderLineId: lines[0]._id, due: 5 }], operationKey: key(),
  });
  expect(await due('ann')).toEqual([false]);
  expect(await due('ben')).toEqual([true]);
  expect(await code(receive('ben'))).toBe('SELF_RECEIPT');
});

it('says when the buyer of held goods issued the order that still needs them', async () => {
  const s = await setup();
  const orderId = await s.order([{ quantity: 4, unitCost: 100 }], { by: 'ann' });
  await s.receive(orderId, [2], { quantity: 2 });
  await s.setPolicy({ separateReceiving: true });
  const path = async (by: Person) => (await s.as(by).query(p.holds, { branchId: s.branchId, status: 'open', ...page })).page[0].acceptPath;
  expect(await path('ann')).toMatchObject({ kind: 'own_order', selfReceiptBlocked: true });
  expect(await path('ben')).toMatchObject({ kind: 'own_order', selfReceiptBlocked: false });
  const hold = await s.openHold();
  const accept = (by: Person) => s.as(by).mutation(p.acceptHeldGoods, { holdId: hold._id, expectedRevision: hold.revision, quantity: 2, operationKey: key() });
  expect(await code(accept('ann'))).toBe('SELF_RECEIPT');
  await accept('ben');
  expect(await s.onHand()).toBe(4);
});

// ---------- Who may approve an issue ----------

it('says who may approve an order over the limit, by the rules the server enforces', async () => {
  const { as, detail, order, setPolicy } = await setup();
  await setPolicy({ directOrderLimit: 1_000 });
  // Ben wrote the draft and Ann sent it for approval.
  const orderId = await order([{ quantity: 2, unitCost: 1_000 }], { by: 'ben', issue: false });
  const draft = await detail(orderId);
  expect(draft.issueDecision).toEqual({ approve: false, sendBack: false });
  await as('ann').mutation(p.issuePurchaseOrder, { orderId, expectedRevision: draft.order.revision, operationKey: key() });
  const { order: row } = await detail(orderId);
  const approve = (by: Person) => as(by).mutation(p.approvePurchaseOrderIssue, { orderId, expectedRevision: row.revision, operationKey: key() });
  expect((await detail(orderId, 'ann')).issueDecision).toEqual({ approve: false, sendBack: false });
  expect(await code(approve('ann'))).toBe('SELF_APPROVAL');
  // The creator may send it back but not approve it.
  expect((await detail(orderId, 'ben')).issueDecision).toEqual({ approve: false, sendBack: true });
  expect(await code(approve('ben'))).toBe('SELF_APPROVAL');
  expect((await detail(orderId, 'buyer')).issueDecision).toEqual({ approve: false, sendBack: false });
  expect((await detail(orderId, 'approver')).issueDecision).toEqual({ approve: true, sendBack: true });
  await approve('approver');
  expect((await detail(orderId, 'approver')).issueDecision).toEqual({ approve: false, sendBack: false });
});

// ---------- Last supplier and price ----------

it('answers the last supplier and price of each item, from orders and receipts', async () => {
  const { t, ann, as, branchId, hat, cap, visor, supplierId, addSupplier, order, receive } = await setup();
  const other = await addSupplier('Blue Coast', 3);
  const last = async (variantIds = [hat]) => as('buyer').query(quick.lastPurchases, { branchId, variantIds });
  expect(await last()).toEqual([{ variantId: hat, supplier: null, price: null }]);
  const first = await order([{ quantity: 2, unitCost: 45_000 }, { variantId: cap, quantity: 2, unitCost: 9_900 }]);
  await receive(first, [2, 2]);
  expect(await last([hat, cap, visor])).toEqual([
    { variantId: hat, supplier: { id: supplierId, name: 'Andaman Hats' }, price: { unitCost: 45_000, supplierName: 'Andaman Hats' } },
    { variantId: cap, supplier: { id: supplierId, name: 'Andaman Hats' }, price: { unitCost: 9_900, supplierName: 'Andaman Hats' } },
    { variantId: visor, supplier: null, price: null },
  ]);
  // A draft and a cancelled order never count; an issued order does, before anything arrives.
  await order([{ quantity: 1, unitCost: 1 }], { supplier: other, issue: false });
  const cancelled = await order([{ quantity: 1, unitCost: 2 }], { supplier: other });
  const { order: row } = await ann.query(p.order, { orderId: cancelled });
  await ann.mutation(p.closePurchaseOrderRemainder, { orderId: cancelled, expectedRevision: row.revision, reason: 'No stock', operationKey: key() });
  expect((await last())[0]).toMatchObject({ supplier: { id: supplierId }, price: { unitCost: 45_000 } });
  // An order without a price names the supplier; the price stays the last one known.
  await order([{ quantity: 1, priceTbc: true }], { supplier: other });
  expect((await last())[0]).toEqual({ variantId: hat, supplier: { id: other, name: 'Blue Coast', leadTimeDays: 3 }, price: { unitCost: 45_000, supplierName: 'Andaman Hats' } });
  // A delivery without an order is newer than both.
  await as('receiver').mutation(p.receiveWithoutOrder, {
    branchId, supplierId, reason: 'Rush delivery', bypassOpenOrders: true, lines: [{ variantId: hat, accepted: 1, unitCost: 47_000 }], operationKey: key(),
  });
  expect((await last())[0]).toMatchObject({ supplier: { id: supplierId }, price: { unitCost: 47_000 } });
  // An inactive supplier isn't suggested, and neither is the one before it.
  await t.run(ctx => ctx.db.patch(supplierId, { status: 'inactive' }));
  expect((await last())[0]).toMatchObject({ supplier: null, price: { unitCost: 47_000 } });
});

it('forgets the price and supplier of a delivery that was corrected away in full', async () => {
  const { ann, as, branchId, hat, supplierId, addSupplier } = await setup();
  const other = await addSupplier('Blue Coast');
  const deliver = async (from: Id<'suppliers'>, unitCost: number) => {
    const { id } = await ann.mutation(p.receiveWithoutOrder, {
      branchId, supplierId: from, reason: 'Rush delivery', bypassOpenOrders: true, lines: [{ variantId: hat, accepted: 2, unitCost }], operationKey: key(),
    });
    return (await ann.query(p.receipt, { receiptId: id as Id<'supplierReceipts'> })).lines[0]._id;
  };
  const last = async () => (await as('buyer').query(quick.lastPurchases, { branchId, variantIds: [hat] }))[0];
  await deliver(supplierId, 45_000);
  const wrong = await deliver(other, 99_000);
  const correct = (quantity: number) => ann.mutation(p.correctReceipt, { receiptLineId: wrong, quantity, reason: 'Posted by mistake', operationKey: key() });
  // Half of it is still a delivery.
  await correct(1);
  expect(await last()).toMatchObject({ supplier: { id: other }, price: { unitCost: 99_000 } });
  await correct(1);
  expect(await last()).toMatchObject({ supplier: { id: supplierId }, price: { unitCost: 45_000, supplierName: 'Andaman Hats' } });
});

it('names the items already on a draft or requested, to buyers only, so they are not ordered twice', async () => {
  const { as, ann, branchId, hat, cap, visor, order } = await setup();
  const waiting = (by: Person = 'buyer') => as(by).query(quick.waitingItems, { branchId });
  await order([{ quantity: 2, unitCost: 100 }]);
  await expect(waiting()).resolves.toEqual([]);
  const orderId = await order([{ variantId: cap, quantity: 2 }], { issue: false });
  await expect(waiting()).resolves.toEqual([{ variantId: cap, orderId, reference: expect.any(String) }]);

  // A request nobody has sent yet asks for nothing.
  const saved = await ann.mutation(p.saveRequest, { branchId, lines: [{ variantId: visor, quantity: 3 }], operationKey: key() });
  const requestId = saved.id as Id<'purchaseRequests'>;
  expect((await waiting()).map(row => row.variantId)).toEqual([cap]);
  const sent = await ann.mutation(p.submitRequestForApproval, { requestId, expectedRevision: saved.revision!, operationKey: key() });
  await expect(waiting()).resolves.toContainEqual({ variantId: visor, requestId, reference: expect.any(String) });
  // Approved and not yet ordered, it is still waiting; once an order takes it, it isn't.
  await as('ben').mutation(p.approvePurchaseRequest, { requestId, expectedRevision: sent.revision!, operationKey: key() });
  expect((await waiting()).map(row => row.variantId)).toContain(visor);
  const [line] = (await ann.query(p.request, { requestId })).lines;
  await order([{ variantId: visor, quantity: 3, unitCost: 100, requestLineId: line._id }], { requestId });
  expect((await waiting()).map(row => row.variantId)).toEqual([cap]);
  expect((await waiting()).some(row => row.variantId === hat)).toBe(false);
  expect(await code(waiting('receiver'))).toBe('STOCK_FORBIDDEN');
});

it('saves a low-stock draft only for items nothing is coming for, once however often it is asked', async () => {
  const { t, as, branchId, hat, cap, visor, supplierId, order } = await setup();
  await t.run(async ctx => {
    for (const variantId of [hat, cap, visor]) {
      await ctx.db.insert('stockReorderPoints', { branchId, variantId, quantity: 10, revision: 1, changedBy: 'owner', changedAt: Date.now(), low: true });
    }
  });
  const save = (variantIds: Id<'productVariants'>[], operationKey = key()) => as('buyer').mutation(quick.saveLowStockOrder, {
    branchId, supplierId, lines: variantIds.map(variantId => ({ variantId, quantity: 11 })), operationKey,
  });
  const orderCount = () => t.run(async ctx => (await ctx.db.query('purchaseOrders').collect()).length);

  const operationKey = key();
  const first = await save([hat], operationKey);
  // The answer got lost: the same ask returns the same draft, although the item is on a draft now.
  await expect(save([hat], operationKey)).resolves.toEqual(first);
  // A colleague's tap for the same item saves nothing, and takes no other item with it.
  expect(await code(save([hat, cap]))).toBe('ALREADY_ORDERED');
  // Issued in between: what is on order covers the item.
  await order([{ variantId: cap, quantity: 11, unitCost: 100 }]);
  expect(await code(save([cap]))).toBe('ALREADY_ORDERED');
  expect(await orderCount()).toBe(2);
  // Coming, but not enough to get above the reorder point: the rest can still be ordered.
  await order([{ variantId: visor, quantity: 4, unitCost: 100 }]);
  await save([visor]);
  expect(await orderCount()).toBe(4);

  const levels = await as('buyer').query(quick.itemLevels, { branchId, variantIds: [cap, visor] });
  expect(levels).toEqual([
    { variantId: cap, onHand: 0, onOrder: 11, reorderPoint: 10 },
    { variantId: visor, onHand: 0, onOrder: 4, reorderPoint: 10 },
  ]);
  expect(await code(as('receiver').query(quick.itemLevels, { branchId, variantIds: [cap] }))).toBe('STOCK_FORBIDDEN');
});

it('counts what of a delivery is already on a transfer, and which items can still go', async () => {
  const { t, ann, as, branchId, hat, cap, supplierId } = await setup();
  const otherId = await t.run(ctx => seedTestBranch(ctx, 'beach-shop'));
  const { id } = await ann.mutation(p.receiveWithoutOrder, {
    branchId, supplierId, reason: 'Rush delivery', bypassOpenOrders: true, operationKey: key(),
    lines: [{ variantId: hat, accepted: 5, unitCost: 100 }, { variantId: cap, accepted: 2, unitCost: 100 }],
  });
  const receiptId = id as Id<'supplierReceipts'>;
  const onward = (by: Person = 'ann') => as(by).query(api.commerce.stockExpansion.onwardFromReceipt, { branchId, receiptId, variantIds: [hat, cap] });
  await t.run(ctx => ctx.db.patch(cap, { status: 'archived' }));
  await expect(onward()).resolves.toEqual([{ variantId: hat, sent: 0, active: true }, { variantId: cap, sent: 0, active: false }]);

  const send = (quantity: number, requestId: string) => ann.mutation(api.commerce.stockExpansion.createTransfer, {
    originId: branchId, destinationId: otherId, requestId, fromReceiptId: receiptId, lines: [{ variantId: hat, quantity }],
  });
  const first = await send(3, 'onward-1');
  await send(1, 'onward-2');
  expect((await onward())[0]).toMatchObject({ sent: 4 });
  // A cancelled transfer took nothing with it.
  await t.run(ctx => ctx.db.patch(first, { state: 'cancelled' }));
  expect((await onward())[0]).toMatchObject({ sent: 1 });
  expect(await code(onward('buyer'))).toBe('STOCK_FORBIDDEN');
  // Only the branch that received the delivery can send from it.
  await expect(ann.mutation(api.commerce.stockExpansion.createTransfer, {
    originId: otherId, destinationId: branchId, requestId: 'onward-3', fromReceiptId: receiptId, lines: [{ variantId: hat, quantity: 1 }],
  })).rejects.toThrow();
});

it('gives last prices to buyers only, 50 items at a time', async () => {
  const { as, branchId, hat } = await setup();
  for (const person of ['receiver', 'approver', 'lead'] as const) {
    expect(await code(as(person).query(quick.lastPurchases, { branchId, variantIds: [hat] }))).toBe('STOCK_FORBIDDEN');
  }
  expect(await code(as('buyer').query(quick.lastPurchases, { branchId, variantIds: Array.from({ length: 51 }, () => hat) }))).toBe('TOO_MANY_LINES');
});

// ---------- What the buttons say about the limit ----------

it('sends for approval exactly the orders the Issue button says it will', async () => {
  const s = await setup();
  const limit = 100_000;
  await s.setPolicy({ directOrderLimit: limit });
  const pack = { label: 'Box', size: 12 };
  await s.t.run(ctx => ctx.db.patch(s.visor, { purchasePack: pack }));
  const cases: { quantity: number; unitCost?: number; priceTbc?: boolean; pack?: typeof pack }[][] = [
    [{ quantity: 10, unitCost: 10_000 }], [{ quantity: 10, unitCost: 10_001 }],
    [{ quantity: 24, unitCost: 50_000, pack }], [{ quantity: 36, unitCost: 50_000, pack }],
    [{ quantity: 1, priceTbc: true }], [{ quantity: 3, unitCost: 20_000 }, { quantity: 2, unitCost: 20_000 }], [{ quantity: 3, unitCost: 20_000 }, { quantity: 3, unitCost: 20_000 }],
  ];
  const sent: boolean[] = [];
  for (const lines of cases) {
    const draft = await s.as('buyer').mutation(p.saveOrder, {
      branchId: s.branchId, supplierId: s.supplierId, lines: lines.map((line, i) => ({ variantId: line.pack ? s.visor : [s.hat, s.cap][i], ...line })), operationKey: key(),
    });
    const issued = await s.as('buyer').mutation(p.issuePurchaseOrder, { orderId: draft.id as Id<'purchaseOrders'>, expectedRevision: draft.revision!, operationKey: key() });
    sent.push(issued.awaitingApproval ?? false);
  }
  expect(cases.map(lines => orderApprovalReason(limit, { fromRequest: false, pricesOptional: false }, lines) !== null)).toEqual(sent);
  expect(sent).toEqual([false, true, false, true, true, false, true]);
});

it('refuses exactly the held units its sheet says are over the limit', async () => {
  const s = await setup();
  await openWithExtra(s);
  // ฿3,000 is ordered, so four more hats at ฿250 reach the limit and a fifth passes it.
  await s.setPolicy({ directOrderLimit: 400_000 });
  const { plan, accept } = await extra(s);
  const limit = plan?.kind === 'amend' ? plan.limit : null;
  expect([4, 5].map(quantity => extraApprovalReason(limit, { quantity, unitCost: 25_000 }))).toEqual([null, 'over_limit']);
  expect(await code(accept({ quantity: 5 }))).toBe('DIRECT_ORDER_LIMIT');
  await accept({ quantity: 4 });
  expect(await s.onHand()).toBe(14);
});

it('lets unpriced held units join a linked order already approved above the limit, as its sheet says', async () => {
  const s = await setup();
  const { ann, branchId, hat, cap, supplierId } = s;
  const first = await s.order([{ quantity: 10, unitCost: 25_000 }]);
  await s.receive(first, [10], { quantity: 6 });
  await s.setPolicy({ directOrderLimit: 100_000 });
  // The linked order is worth ฿1,500, so another approver approves it.
  const draft = await ann.mutation(p.saveOrder, {
    branchId, supplierId, forHoldId: (await s.openHold())._id, lines: [{ variantId: hat, quantity: 6, unitCost: 25_000 }], operationKey: key(),
  });
  const orderId = draft.id as Id<'purchaseOrders'>;
  const sent = await ann.mutation(p.issuePurchaseOrder, { orderId, expectedRevision: draft.revision!, operationKey: key() });
  await s.as('ben').mutation(p.approvePurchaseOrderIssue, { orderId, expectedRevision: sent.revision!, operationKey: key() });
  // One hat is still due, so the order stays open for the caps that came too.
  await s.receive(orderId, [5], { quantity: 3, variantId: cap });
  const { plan, accept } = await extra(s);
  const limit = plan?.kind === 'amend' ? plan.limit : null;
  expect(limit).toMatchObject({ limit: 100_000, value: 150_000, exempt: true });
  expect([undefined, 100].map(unitCost => extraApprovalReason(limit, { quantity: 3, unitCost }))).toEqual([null, 'over_limit']);
  expect(await code(accept({ unitCost: 100 }))).toBe('DIRECT_ORDER_LIMIT');
  // As the sheet sends it when the price box is left empty.
  await accept();
  expect(await s.onHand(cap)).toBe(3);
});

// ---------- Held goods beyond the order ----------

type Way = { kind: 'amend'; orderRevision: number } | { kind: 'new_order'; supplierId: Id<'suppliers'> };
async function extra(s: Setup, by: Person = 'buyer') {
  const hold = await s.openHold();
  const plan = await s.as(by).query(quick.heldExtraPlan, { holdId: hold._id });
  const way: Way | undefined = plan?.kind === 'amend' ? { kind: 'amend', orderRevision: plan.orderRevision }
    : plan?.kind === 'new_order' ? { kind: 'new_order', supplierId: plan.supplier?.id ?? s.supplierId } : undefined;
  const accept = (args: Record<string, unknown> = {}, who: Person = by) => s.as(who).mutation(quick.acceptHeldExtraGoods, {
    holdId: hold._id, expectedRevision: hold.revision, quantity: hold.quantity - hold.acceptedQuantity,
    way: way ?? { kind: 'new_order', supplierId: s.supplierId }, operationKey: key(), ...args,
  } as never);
  return { hold, plan, accept };
}
/** An open order (caps still due) whose hats are all in, with 6 more hats held. */
async function openWithExtra(s: Setup) {
  const orderId = await s.order([{ quantity: 10, unitCost: 25_000 }, { variantId: s.cap, quantity: 5, unitCost: 10_000 }]);
  await s.receive(orderId, [10, 0], { quantity: 6 });
  return orderId;
}

it('adds held units to their open order and accepts them, in one step', async () => {
  const s = await setup();
  const orderId = await openWithExtra(s);
  const { hold, plan, accept } = await extra(s);
  expect(plan).toMatchObject({ kind: 'amend', orderId, max: 6, supplier: { name: 'Andaman Hats' }, line: { unitCost: 25_000 }, limit: null });
  const operationKey = key();
  const receipt = await accept({ operationKey });
  // A retry of the same tap posts nothing more.
  expect(await accept({ operationKey })).toEqual(receipt);
  expect(await s.onHand()).toBe(16);
  expect(await s.onOrder()).toBe(0);
  expect(await s.onOrder(s.cap)).toBe(5);
  const after = await s.detail(orderId);
  expect(after.order).toMatchObject({ status: 'partially_received', issuedRevision: 2, orderedUnits: 21, acceptedUnits: 16, dueUnits: 5 });
  expect(after.lines[0]).toMatchObject({ ordered: 16, accepted: 16, acceptedValue: 400_000 });
  expect(await s.openHold()).toBeUndefined();
  const [posted] = (await s.ann.query(p.receipt, { receiptId: receipt.id as Id<'supplierReceipts'> })).lines;
  expect(posted).toMatchObject({ accepted: 6, unitCost: 25_000, holdId: hold._id, holdQuantity: 6 });
  expect(await s.as('buyer').query(quick.heldExtraPlan, { holdId: hold._id })).toBeNull();
});

it('accepts part of the held units and leaves the rest held', async () => {
  const s = await setup();
  await openWithExtra(s);
  const { accept } = await extra(s);
  expect(await code(accept({ quantity: 7 }))).toBe('HOLD_EXCEEDED');
  expect(await code(accept({ quantity: 0 }))).toBe('INVALID_QUANTITY');
  await accept({ quantity: 4 });
  expect(await s.openHold()).toMatchObject({ unresolved: 2, status: 'open' });
  expect(await s.onHand()).toBe(14);
});

it('refuses a hold or an order that changed, and posts nothing', async () => {
  const s = await setup();
  const orderId = await openWithExtra(s);
  const { hold, plan, accept } = await extra(s);
  expect(await code(accept({ expectedRevision: hold.revision + 1 }))).toBe('STALE');
  if (plan?.kind !== 'amend') throw new Error('Expected an open order');
  expect(await code(accept({ way: { kind: 'amend', orderRevision: plan.orderRevision - 1 } }))).toBe('STALE');
  // Reviewed as a new order, but the order is open.
  expect(await code(accept({ way: { kind: 'new_order', supplierId: s.supplierId } }))).toBe('STALE');
  // The rest arrives meanwhile, so the order closes.
  await s.receive(orderId, [0, 5]);
  expect(await code(accept())).toBe('STALE');
  expect(await s.onHand()).toBe(10);
  expect((await s.detail(orderId)).order.issuedRevision).toBe(1);
});

it('raises a linked order for held units whose order is closed, and accepts them on it', async () => {
  const s = await setup();
  const orderId = await s.order([{ quantity: 10, unitCost: 25_000 }], { expectedDate: today() });
  await s.receive(orderId, [10], { quantity: 6 });
  const { hold, plan, accept } = await extra(s, 'buyerReceiver');
  expect(plan).toMatchObject({ kind: 'new_order', max: 6, supplier: { id: s.supplierId }, lastPrice: { unitCost: 25_000 } });
  const other = await s.addSupplier('Blue Coast');
  expect(await code(accept({ way: { kind: 'new_order', supplierId: other } }))).toBe('SUPPLIER_MISMATCH');
  const receipt = await accept({ unitCost: 25_000 });
  expect(await s.onHand()).toBe(16);
  expect(await s.onOrder()).toBe(0);
  const rows = await s.orders();
  expect(rows).toHaveLength(2);
  // The first order stays as it was; the goods were here already, so the new one never counts as an on-time delivery.
  expect(rows[0]).toMatchObject({ status: 'received', orderedUnits: 10, issuedRevision: 1 });
  expect(rows[1]).toMatchObject({ status: 'received', forHoldId: hold._id, orderedUnits: 6, acceptedUnits: 6, totalCost: 150_000 });
  expect(rows[1].expectedDate).toBeUndefined();
  expect((await s.ann.query(p.receipt, { receiptId: receipt.id as Id<'supplierReceipts'> })).receipt.orderId).toBe(rows[1]._id);
  expect((await s.t.run(ctx => ctx.db.get(hold._id)))).toMatchObject({ status: 'accepted', acceptedQuantity: 6, acceptedOrderId: rows[1]._id });
});

it('needs a receiver as well as a buyer to receive a new order, and leaves nothing behind otherwise', async () => {
  const s = await setup();
  const orderId = await s.order([{ quantity: 10, unitCost: 25_000 }]);
  await s.receive(orderId, [10], { quantity: 6 });
  const hold = await s.openHold();
  const everything = () => s.t.run(ctx => Promise.all(Object.keys(schema.tables).map(name => ctx.db.query(name as 'products').collect())));
  const before = await everything();
  // The buyer is told up front, so their button names the longer way instead.
  expect(await s.as('buyer').query(quick.heldExtraPlan, { holdId: hold._id })).toMatchObject({ kind: 'blocked', code: 'RECEIVER_NEEDED' });
  for (const person of ['buyer', 'receiver'] as const) {
    expect(await code((await extra(s, 'buyerReceiver')).accept({ unitCost: 25_000 }, person))).toBe('STOCK_FORBIDDEN');
  }
  expect(await everything()).toEqual(before);
  await (await extra(s, 'buyerReceiver')).accept({ unitCost: 25_000 });
  expect(await s.onHand()).toBe(16);
  expect(await s.onOrder()).toBe(0);
});

it('names the linked order the goods already have, so no second one is offered', async () => {
  const s = await setup();
  const { ann, branchId, hat, supplierId } = s;
  const first = await s.order([{ quantity: 10, unitCost: 25_000 }]);
  await s.receive(first, [10], { quantity: 6 });
  const path = async () => (await s.as('buyer').query(p.holds, { branchId, status: 'open', ...page })).page[0].acceptPath;
  expect(await path()).not.toHaveProperty('replacement');
  const holdId = (await s.openHold())._id;
  const save = () => ann.mutation(p.saveOrder, { branchId, supplierId, forHoldId: holdId, lines: [{ variantId: hat, quantity: 6 }], operationKey: key() });
  const draft = await save();
  const orderId = draft.id as Id<'purchaseOrders'>;
  // Its number and nothing about what it costs, as a draft and once issued.
  const named = { kind: 'order_closed', replacement: { orderId, orderReference: draft.reference } };
  expect(await path()).toMatchObject(named);
  expect(Object.keys((await path() as { replacement: object }).replacement)).toEqual(['orderId', 'orderReference']);
  expect(await code(save())).toBe('REPLACEMENT_EXISTS');
  await ann.mutation(p.issuePurchaseOrder, { orderId, expectedRevision: draft.revision!, operationKey: key() });
  expect(await path()).toMatchObject(named);
  // A cancelled one is no longer in the way.
  const { order } = await ann.query(p.order, { orderId });
  await ann.mutation(p.closePurchaseOrderRemainder, { orderId, expectedRevision: order.revision, reason: 'No stock', operationKey: key() });
  expect(await path()).not.toHaveProperty('replacement');
});

it('leaves held units to their linked order, also one raised after the sheet was opened', async () => {
  const s = await setup();
  const orderId = await openWithExtra(s);
  const { hold, plan, accept } = await extra(s);
  expect(plan).toMatchObject({ kind: 'amend' });
  const linked = await s.ann.mutation(p.saveOrder, {
    branchId: s.branchId, supplierId: s.supplierId, forHoldId: hold._id, lines: [{ variantId: s.hat, quantity: 6 }], operationKey: key(),
  });
  // As a draft and once issued, the linked order is the one that takes the units.
  for (const issue of [false, true]) {
    if (issue) await s.ann.mutation(p.issuePurchaseOrder, { orderId: linked.id as Id<'purchaseOrders'>, expectedRevision: linked.revision!, operationKey: key() });
    expect(await s.as('buyer').query(quick.heldExtraPlan, { holdId: hold._id }))
      .toMatchObject({ kind: 'blocked', code: 'REPLACEMENT_EXISTS', orderReference: linked.reference });
    expect(await code(accept())).toBe('REPLACEMENT_EXISTS');
  }
  expect(await s.onHand()).toBe(10);
  expect((await s.detail(orderId)).order.issuedRevision).toBe(1);
});

it('adds an item its open order never had, at a price the buyer gives', async () => {
  const s = await setup();
  const orderId = await s.order([{ variantId: s.cap, quantity: 5, unitCost: 10_000 }]);
  await s.receive(orderId, [2], { quantity: 3 });
  const { plan, accept } = await extra(s);
  expect(plan).toMatchObject({ kind: 'amend', max: 3, priceRequired: true, lastPrice: null });
  expect(plan).not.toHaveProperty('line');
  expect(await code(accept())).toBe('PRICE_REQUIRED');
  expect((await s.detail(orderId)).lines).toHaveLength(1);
  await accept({ priceTbc: true });
  expect((await s.detail(orderId)).lines[1]).toMatchObject({ variantId: s.hat, ordered: 3, accepted: 3, priceTbc: true });
  expect(await s.onHand()).toBe(3);
});

it('keeps the direct order limit: nothing is accepted above it', async () => {
  const s = await setup();
  const orderId = await openWithExtra(s);
  // Ordered: 10 × ฿250 + 5 × ฿100 = ฿3,000; six more hats make it ฿4,500.
  await s.setPolicy({ directOrderLimit: 400_000 });
  const { plan, accept } = await extra(s);
  expect(plan).toMatchObject({ limit: { limit: 400_000, value: 300_000, unpriced: false } });
  expect(await code(accept())).toBe('DIRECT_ORDER_LIMIT');
  expect((await s.detail(orderId)).order).toMatchObject({ issuedRevision: 1, orderedUnits: 15 });
  expect(await s.onHand()).toBe(10);
  expect(await s.onOrder()).toBe(0);
  // Four hats stay under it, and another approver with the buyer role may go over.
  await accept({ quantity: 4 });
  const second = await extra(s, 'ben');
  expect(second.plan).toMatchObject({ limit: null, max: 2 });
  await second.accept();
  expect(await s.onHand()).toBe(16);
});

it('sends a new linked order above the limit for approval and accepts nothing', async () => {
  const s = await setup();
  const orderId = await s.order([{ quantity: 10, unitCost: 25_000 }]);
  await s.receive(orderId, [10], { quantity: 6 });
  await s.setPolicy({ directOrderLimit: 100_000 });
  const { hold, plan, accept } = await extra(s, 'buyerReceiver');
  expect(plan).toMatchObject({ kind: 'new_order', limit: { limit: 100_000, value: 0 } });
  const sent = await accept({ unitCost: 25_000 });
  expect(sent.awaitingApproval).toBe(true);
  expect(await s.onHand()).toBe(10);
  expect(await s.openHold()).toMatchObject({ _id: hold._id, unresolved: 6 });
  // The order waits for a different approver, and the hold can't get a second one.
  expect(await s.as('buyerReceiver').query(quick.heldExtraPlan, { holdId: hold._id })).toMatchObject({ kind: 'blocked', code: 'REPLACEMENT_EXISTS', orderReference: sent.reference });
  expect(await code(accept({ unitCost: 100 }))).toBe('REPLACEMENT_EXISTS');
});

it('uses the request approval left for a requested item, never more', async () => {
  const s = await setup();
  const draft = await s.ann.mutation(p.saveRequest, { branchId: s.branchId, lines: [{ variantId: s.hat, quantity: 14 }, { variantId: s.cap, quantity: 5 }], operationKey: key() });
  const requestId = draft.id as Id<'purchaseRequests'>;
  const sent = await s.ann.mutation(p.submitRequestForApproval, { requestId, expectedRevision: draft.revision!, operationKey: key() });
  await s.as('approver').mutation(p.approvePurchaseRequest, { requestId, expectedRevision: sent.revision!, operationKey: key() });
  const [hats, caps] = (await s.ann.query(p.request, { requestId })).lines;
  await s.setPolicy({ directOrder: false });
  const orderId = await s.order([
    { quantity: 10, unitCost: 100, requestLineId: hats._id }, { variantId: s.cap, quantity: 5, unitCost: 100, requestLineId: caps._id },
  ], { requestId });
  await s.receive(orderId, [10, 0], { quantity: 6 });
  const { plan, accept } = await extra(s);
  expect(plan).toMatchObject({ kind: 'amend', max: 4, limit: null });
  expect(await code(accept({ quantity: 5 }))).toBe('ALLOCATION_CHANGED');
  await accept({ quantity: 4 });
  // Nothing left to approve against, and direct orders are off.
  expect((await extra(s)).plan).toMatchObject({ kind: 'blocked', code: 'DIRECT_ORDER_DISABLED' });
  expect(await code((await extra(s)).accept())).toBe('DIRECT_ORDER_DISABLED');
  expect(await s.onHand()).toBe(14);
});

it('needs the buyer role, and leaves it to two people where receiving is separate', async () => {
  const s = await setup();
  const orderId = await openWithExtra(s);
  const { accept, hold } = await extra(s);
  for (const person of ['receiver', 'approver', 'lead'] as const) {
    expect(await code(accept({}, person))).toBe('STOCK_FORBIDDEN');
    expect(await code(s.as(person).query(quick.heldExtraPlan, { holdId: hold._id }))).toBe('STOCK_FORBIDDEN');
  }
  await s.setPolicy({ separateReceiving: true });
  expect((await extra(s)).plan).toMatchObject({ kind: 'blocked', code: 'SELF_RECEIPT' });
  expect(await code(accept())).toBe('SELF_RECEIPT');
  expect((await s.detail(orderId)).order.issuedRevision).toBe(1);
  expect(await s.onHand()).toBe(10);
});

it('needs the lot of a lot-tracked item, and undoes the amendment without it', async () => {
  const s = await setup();
  await s.t.run(ctx => ctx.db.insert('stockTracking', { variantId: s.hat, enabledBy: 'owner', enabledAt: Date.now() }));
  const orderId = await s.order([{ quantity: 10, unitCost: 100 }, { variantId: s.cap, quantity: 5, unitCost: 100 }]);
  const { order: row, lines } = await s.detail(orderId);
  const expiresAt = Date.parse(`${addDays(today(), 200)}T00:00:00+07:00`);
  await s.as('receiver').mutation(p.receivePurchaseOrder, {
    orderId, expectedIssuedRevision: row.issuedRevision, operationKey: key(), lines: [{ orderLineId: lines[0]._id, accepted: 10, lotReceipt: { code: 'H-1', expiresAt } }],
    held: [{ variantId: s.hat, quantity: 6, reason: 'More than we ordered' }],
  });
  const { accept } = await extra(s);
  await expect(accept()).rejects.toThrow(/lot/i);
  expect((await s.detail(orderId)).order).toMatchObject({ issuedRevision: 1, orderedUnits: 15 });
  await accept({ lotReceipt: { code: 'H-2', expiresAt } });
  expect(await s.onHand()).toBe(16);
});

it('takes a new order instead where the order line already took more than it ordered', async () => {
  const s = await setup();
  await s.setPolicy({ overReceiptTolerancePct: 10 });
  const orderId = await s.order([{ quantity: 10, unitCost: 100 }, { variantId: s.cap, quantity: 5, unitCost: 100 }]);
  await s.receive(orderId, [11, 0], { quantity: 6 });
  const { plan, accept } = await extra(s, 'buyerReceiver');
  expect(plan).toMatchObject({ kind: 'new_order' });
  await accept();
  expect(await s.onHand()).toBe(17);
  expect(await s.onOrder()).toBe(0);
});
