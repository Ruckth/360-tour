// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { fillDefaultSellers } from './pos/private/finalizeOrderPayment';

const modules = import.meta.glob('./**/*.ts');
const now = Date.parse('2026-12-16T03:00:00Z');
const refusal = (code: string) => ({ data: expect.objectContaining({ code }) });

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Owner, manager and cashier; Bee is linked to the cashier's login, Kanya to nobody, Old Hand archived. */
async function setup({ on = true } = {}) {
  vi.stubEnv('STAFF_PAY_ENABLED', on ? 'true' : 'false');
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
  const branchId = await owner.run(ctx => seedTestBranch(ctx));
  const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
  const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
  for (const [email, role, client] of [['manager@example.com', 'manager', manager], ['cashier@example.com', 'cashier', cashier]] as const) {
    await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [branchId] });
    await client.mutation(api.auth.staffAccess.claimInvite, {});
  }
  const person = (name: string, status: 'active' | 'archived' = 'active') => t.run(ctx => ctx.db.insert('staff', {
    name, role: 'Therapist', color: '#336699', workingHours: [], breaks: [], status, createdAt: now, updatedAt: now,
  }));
  const bee = await person('Bee Sukjai');
  const kanya = await person('Kanya');
  const oldHand = await person('Old Hand', 'archived');
  await owner.mutation(api.services.intake.setFulfillmentAccount, { staffId: bee, email: 'cashier@example.com' });
  const { serviceId, addOnId } = await t.run(async ctx => ({
    serviceId: await ctx.db.insert('services', {
      slug: 'massage', name: 'Massage', description: '', category: 'Spa', durationMin: 60, bufferMin: 0,
      price: 100000, currency: 'THB', staffIds: [], status: 'active', createdAt: now, updatedAt: now,
    }),
    addOnId: await ctx.db.insert('stayAddOns', {
      name: 'BBQ set', description: '', price: 150000, currency: 'THB', chargeUnit: 'per_evening', vatProfile: 'standard',
      noticeHours: 0, limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [], requiresConfirmation: false,
      questionPreferences: {}, status: 'active', revision: 1, createdAt: now, updatedAt: now,
    }),
  }));
  const view = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const line = (lineId: Id<'orderLines'>) => t.run(ctx => ctx.db.get(lineId)) as Promise<Doc<'orderLines'>>;
  /** A draft with a walk-in service, a stay add-on and a custom extra. */
  const draft = async () => {
    const service = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
    const addOn = await owner.mutation(api.pos.commands.addItem.addItem, { orderId: service.orderId, item: { kind: 'stay_addon', stayAddOnId: addOnId, qty: 1 } });
    const extra = await owner.mutation(api.pos.commands.addItem.addItem, { orderId: service.orderId, item: { kind: 'extra', name: 'Towel', price: 10000 } });
    return { orderId: service.orderId, serviceLine: service.lineId, addOnLine: addOn.lineId, extraLine: extra.lineId };
  };
  const pay = async (client: typeof owner, orderId: Id<'orders'>) => {
    const current = await view(orderId);
    return client.mutation(api.pos.commands.settleOrder.settleOrder, {
      orderId, idempotencyKey: `pay:${orderId}`, expectedDue: current.totals.due, expectedRevision: current.order.revision,
      tenders: [{ method: 'cash', amount: current.totals.due }],
    });
  };
  const history = (orderId: Id<'orders'>) => owner.query(api.pos.orders.orderHistory, { orderId, paginationOpts: { numItems: 20, cursor: null } });
  const corrections = (orderId: Id<'orders'>) => owner.query(api.pos.orderHistoryPages.corrections, { orderId, paginationOpts: { numItems: 20, cursor: null } });
  return { t, owner, manager, cashier, bee, kanya, oldHand, view, line, draft, pay, history, corrections };
}

describe('staff pay seller, switch on', () => {
  it('credits the sold rows to the paying cashier’s linked person; services and plain extras get none', async () => {
    const s = await setup();
    const { orderId, serviceLine, addOnLine, extraLine } = await s.draft();
    await s.pay(s.cashier, orderId);
    expect((await s.line(addOnLine)).sellerId).toBe(s.bee);
    expect((await s.line(serviceLine)).sellerId).toBeUndefined();
    expect((await s.line(extraLine)).sellerId).toBeUndefined();
    expect(await s.view(orderId)).toMatchObject({
      sellerEnabled: true, sellers: { [s.bee]: { id: s.bee, name: 'Bee Sukjai', color: '#336699' } },
    });
  });

  it('leaves sold rows without a seller when the payer is linked to nobody', async () => {
    const s = await setup();
    const { orderId, addOnLine } = await s.draft();
    await s.pay(s.manager, orderId);
    expect((await s.line(addOnLine)).sellerId).toBeUndefined();
    expect((await s.view(orderId)).sellers).toEqual({});
  });

  it('defaults every sold kind (product, package, voucher, top-up, membership, stay add-on) and nothing else', async () => {
    const s = await setup();
    const { orderId } = await s.draft();
    const lines = await s.t.run(async ctx => {
      const planId = await ctx.db.insert('membershipPlans', { name: 'Gold', price: 300000, durationMonths: 12, discountPercent: 1000, categories: ['services'], createdAt: now, createdBy: 'owner@example.com', updatedAt: now });
      const base = { orderId, name: 'Row', unitPrice: 1000, catalogUnitPrice: 1000, currency: 'THB', qty: 1, createdAt: now };
      const rows = [
        { ...base, kind: 'product' as const }, { ...base, kind: 'package' as const }, { ...base, kind: 'voucher' as const },
        { ...base, kind: 'voucher' as const, topUp: true as const }, { ...base, kind: 'extra' as const, membershipPlanId: planId },
        { ...base, kind: 'stay_addon' as const }, { ...base, kind: 'product' as const, sellerId: s.kanya },
        { ...base, kind: 'service' as const }, { ...base, kind: 'room' as const }, { ...base, kind: 'booking' as const },
        { ...base, kind: 'appointment' as const }, { ...base, kind: 'extra' as const },
        { ...base, kind: 'extra' as const, fee: { kind: 'no_show' as const, by: 'owner@example.com', at: now } },
      ];
      const ids = [];
      for (const row of rows) ids.push(await ctx.db.insert('orderLines', row));
      const docs = (await Promise.all(ids.map(id => ctx.db.get(id)))) as Doc<'orderLines'>[];
      await fillDefaultSellers(ctx, docs, 'system:stripe');
      expect(docs.map(doc => doc.sellerId)).toEqual(docs.map((_, i) => i === 6 ? s.kanya : undefined));
      await fillDefaultSellers(ctx, docs, 'Cashier@Example.com');
      return await Promise.all(ids.map(id => ctx.db.get(id)));
    });
    expect(lines.map(row => row?.sellerId)).toEqual([
      s.bee, s.bee, s.bee, s.bee, s.bee, s.bee, s.kanya,
      undefined, undefined, undefined, undefined, undefined, undefined,
    ]);
  });

  it('keeps a seller chosen at the till, logs it like other row edits, and null clears it back to the default', async () => {
    const s = await setup();
    const { orderId, addOnLine } = await s.draft();
    await s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: s.kanya });
    await s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: null });
    expect((await s.line(addOnLine)).sellerId).toBeUndefined();
    await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: s.kanya });
    const changes = (await s.history(orderId)).page.filter(entry => entry.kind === 'line_updated');
    expect(changes[0]).toMatchObject({ before: { lineId: addOnLine }, after: { lineId: addOnLine, sellerId: s.kanya } });
    expect(changes[0].before).not.toHaveProperty('sellerId');
    await s.pay(s.cashier, orderId);
    expect((await s.line(addOnLine)).sellerId).toBe(s.kanya);
  });

  it('refuses a seller on a service row, an archived person, and any row of a paid order', async () => {
    const s = await setup();
    const { orderId, serviceLine, addOnLine } = await s.draft();
    await expect(s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: serviceLine, sellerId: s.bee })).rejects.toMatchObject(refusal('NOT_SELLER_LINE'));
    await expect(s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: s.oldHand })).rejects.toMatchObject(refusal('STAFF_NOT_ACTIVE'));
    await s.pay(s.cashier, orderId);
    await expect(s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: s.kanya })).rejects.toThrow('already paid');
  });

  it('tells the till whether sellers are on and who the signed-in person is', async () => {
    const s = await setup();
    expect(await s.cashier.query(api.pos.catalog.stableCatalog, {})).toMatchObject({ sellerEnabled: true, viewerStaffId: s.bee });
    expect(await s.manager.query(api.pos.catalog.stableCatalog, {})).toMatchObject({ sellerEnabled: true, viewerStaffId: null });
  });
});

describe('changePaidSeller', () => {
  it('lets a manager change a paid row’s seller with a reason, as a correction; a cashier is refused; the key replays', async () => {
    const s = await setup();
    const { orderId, addOnLine } = await s.draft();
    await s.pay(s.cashier, orderId);
    const args = { orderId, lineId: addOnLine, sellerId: s.kanya, reason: '  Shared sale  ', idempotencyKey: 'seller-change-0001' };
    await expect(s.cashier.mutation(api.pos.commands.changePaidSeller.changePaidSeller, args)).rejects.toThrow();
    expect(await s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, args)).toEqual({ sequence: 1, replayed: false });
    expect(await s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, args)).toEqual({ sequence: 1, replayed: true });
    expect((await s.line(addOnLine)).sellerId).toBe(s.kanya);
    const order = await s.view(orderId);
    expect(order.paymentRecord.correctionRevision).toBe(1);
    expect(order.sellers).toMatchObject({ [s.kanya]: { name: 'Kanya' } });
    expect((await s.corrections(orderId)).page).toEqual([expect.objectContaining({
      kind: 'seller', sequence: 1, lineId: addOnLine, sellerBefore: s.bee, sellerAfter: s.kanya, reason: 'Shared sale',
      actor: 'manager@example.com', sellerBeforeName: 'Bee Sukjai', sellerAfterName: 'Kanya',
    })]);
    expect((await s.history(orderId)).page[0]).toMatchObject({
      kind: 'seller_changed', actor: 'manager@example.com', reason: 'Shared sale',
      before: { seller: 'Bee Sukjai' }, after: { seller: 'Kanya' },
    });
    // The same key for another person is someone else's attempt.
    await expect(s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, { ...args, sellerId: s.bee })).rejects.toMatchObject(refusal('CORRECTION_KEY_REUSED'));
    await expect(s.owner.mutation(api.pos.commands.changePaidSeller.changePaidSeller, { ...args, idempotencyKey: 'seller-change-0002' })).rejects.toMatchObject(refusal('SELLER_UNCHANGED'));
  });

  it('names a missing seller as none and refuses bad requests without writing', async () => {
    const s = await setup();
    const { orderId, serviceLine, addOnLine } = await s.draft();
    const change = (patch: Partial<{ orderId: Id<'orders'>; lineId: Id<'orderLines'>; sellerId: Id<'staff'>; reason: string }>, key: string) =>
      s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, { orderId, lineId: addOnLine, sellerId: s.kanya, reason: 'Wrong person', idempotencyKey: key, ...patch });
    await expect(change({}, 'seller-draft-0001')).rejects.toMatchObject(refusal('ORDER_NOT_PAID'));
    await s.pay(s.manager, orderId);
    await expect(change({ lineId: serviceLine }, 'seller-service-01')).rejects.toMatchObject(refusal('NOT_SELLER_LINE'));
    await expect(change({ sellerId: s.oldHand }, 'seller-archived-1')).rejects.toMatchObject(refusal('STAFF_NOT_ACTIVE'));
    await expect(change({ reason: '   ' }, 'seller-reason-001')).rejects.toMatchObject(refusal('INVALID_REASON'));
    await expect(change({ reason: 'x'.repeat(301) }, 'seller-reason-002')).rejects.toMatchObject(refusal('INVALID_REASON'));
    expect((await s.corrections(orderId)).page).toEqual([]);
    await change({ reason: 'Fix missing seller' }, 'seller-fix-00001');
    expect((await s.corrections(orderId)).page[0]).toMatchObject({ sellerBefore: null, sellerAfter: s.kanya, sellerBeforeName: null });
  });
});

describe('staff pay seller, switch off', () => {
  it('changes nothing: no default at payment, no seller edits, no seller fields', async () => {
    const s = await setup({ on: false });
    expect(await s.cashier.query(api.pos.catalog.stableCatalog, {})).toMatchObject({ sellerEnabled: false, viewerStaffId: null });
    const { orderId, addOnLine } = await s.draft();
    await expect(s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: s.bee })).rejects.toMatchObject(refusal('STAFF_PAY_OFF'));
    await s.pay(s.cashier, orderId);
    expect((await s.line(addOnLine)).sellerId).toBeUndefined();
    const order = await s.view(orderId);
    expect(order).not.toHaveProperty('sellerEnabled');
    expect(order).not.toHaveProperty('sellers');
    await expect(s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, {
      orderId, lineId: addOnLine, sellerId: s.kanya, reason: 'Wrong person', idempotencyKey: 'seller-off-00001',
    })).rejects.toMatchObject(refusal('STAFF_PAY_OFF'));
  });
});
