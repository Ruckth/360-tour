import { convexTest } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { expect, vi } from 'vitest';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { resolveCommerceSettings } from '../../convex/commerce/model';
import { keptProfile } from '../../convex/pos/private/customerIds';
import schema from '../../convex/schema';
import { DEFAULT_CASHIER_RULES } from '../../convex/shared/staffTypes';
import { resortTodayIso } from '../../convex/shared/time';
import { asTestOwner, seedTestBranch } from '../../convex/testing/staff.test-support';

/*
 * Gift vouchers at the desk on the real Convex functions (convex-test): a resort with two branches, an owner,
 * a manager and a cashier at the main one, and a till. Everything goes through the public commands, as a screen
 * does, so a test sees what staff see. Shared by convex/pos/vouchers*.test.ts.
 */

const modules = import.meta.glob('/convex/**/*.ts');
const { addToOrder, detail, enterCode, find, onOrder, openSlip } = api.pos.vouchers;
const { adjust } = api.pos.commands.adjust;
type Edit = Pick<FunctionArgs<typeof adjust>, 'kind' | 'input'>;
type Sale = Omit<FunctionArgs<typeof addToOrder>, 'item'> & { item?: FunctionArgs<typeof addToOrder>['item'] };

/** 27 December 2026, noon in Bangkok. */
export const NOON = Date.parse('2026-12-27T05:00:00Z');
export const bangkok = (local: string) => Date.parse(`${local}+07:00`);
export const refusal = (code: string) => ({ data: expect.objectContaining({ code }) });

export async function voucherDesk() {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner', name: 'Owner' });
  const branches = await t.run(async ctx => {
    const main = await seedTestBranch(ctx);
    const town = await seedTestBranch(ctx, 'town');
    for (const role of ['manager', 'cashier'] as const) {
      await ctx.db.insert('staffGrants', { branchIds: [main], role, email: `${role}@example.com`, tokenIdentifier: role, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
    }
    await ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null),
      saleSwitches: { products: 'off', vouchers: 'everyone', sessionPackages: 'off', mixedPackages: 'off' } });
    return { main, town };
  });
  const as = (who: string) => t.withIdentity({ email: `${who}@example.com`, tokenIdentifier: who, emailVerified: true });
  const manager = as('manager'), cashier = as('cashier');
  type Staff = typeof owner;
  const deviceKey = 'test-payment-device-voucher', tabKey = 'test-payment-tab-voucher-a';
  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey });
  let keys = 0;

  const view = async (orderId: Id<'orders'>, who: Staff = owner) => (await who.query(api.pos.orders.getOrder, { orderId }))!;
  const guest = (name: string) => owner.mutation(api.pos.customers.createCustomer, { name });
  /** A bill with one spa oil at `price` satang. */
  const bill = async (price: number, customerId?: Id<'customers'>, who: Staff = owner) =>
    (await who.mutation(api.pos.commands.addItem.addItem, { ...(customerId ? { customerId } : {}), item: { kind: 'extra', name: 'Spa oil', price } })).orderId;
  const voucher = async (id: Id<'vouchers'>) => (await t.run(ctx => ctx.db.get(id)))!;
  const codeOf = async (id: Id<'vouchers'>) => t.run(async ctx => (await ctx.db.get((await ctx.db.get(id))!.activeCodeId!))!.code);
  const entries = (id: Id<'vouchers'>) => t.run(ctx => ctx.db.query('voucherEntries').withIndex('by_voucherId_and_createdAt', q => q.eq('voucherId', id)).collect());

  const start = async (orderId: Id<'orders'>, vouchers: Array<{ voucherId: Id<'vouchers'>; paid: number; goodwill: number }> = [], who: Staff = owner) => {
    const { order, totals } = await view(orderId, who);
    const rest = totals.due - vouchers.reduce((sum, item) => sum + item.paid + item.goodwill, 0);
    // The payer, and the guest of each visit a package session pays for.
    const customers = await t.run(async ctx => {
      const ids = new Set(order.customerId ? [order.customerId] : []);
      for (const line of await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect()) {
        const attendee = line.coverage && line.appointmentId ? (await ctx.db.get(line.appointmentId))?.attendeeId : undefined;
        if (attendee) ids.add((await keptProfile(ctx, attendee))!._id);
      }
      return await Promise.all([...ids].map(async customerId => ({ customerId, revision: (await ctx.db.get(customerId))!.revision ?? 0 })));
    });
    return await who.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId, tillId, tabKey, load: { tillId, deviceKey }, clientKey: `voucher-attempt-${++keys}`, expectedRevision: order.revision, expectedDue: totals.due,
      businessDate: resortTodayIso(), customers,
      vouchers, legs: rest > 0 ? [{ key: `card-${keys}`, method: 'card' as const, amount: rest }] : [],
    });
  };
  type Started = Awaited<ReturnType<typeof start>>;
  const own = (started: Started) => {
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    return { attempt: { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey }, legKey: started.attempt.legs[0]?.key };
  };
  /** The steps of one payment by hand, for two that overlap: the card part's instruction, its outcome, the end. */
  const arm = (started: Started, who: Staff = owner) => who.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...own(started).attempt, load: { tillId, deviceKey }, legKey: own(started).legKey });
  const record = (started: Started, outcome: 'taken' | 'declined', who: Staff = owner) => who.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...own(started).attempt, legKey: own(started).legKey, outcome });
  const settle = (started: Started, who: Staff = owner) => who.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, own(started).attempt);
  /** Pays the bill with these vouchers and the rest by card. */
  const pay = async (orderId: Id<'orders'>, vouchers?: Parameters<typeof start>[1], who: Staff = owner) => {
    const started = await start(orderId, vouchers, who);
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey };
    for (const leg of started.attempt.legs) {
      await who.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...attempt, load: { tillId, deviceKey }, legKey: leg.key });
      await who.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: leg.key, outcome: 'taken' });
    }
    return await who.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, attempt);
  };
  /** Sells one voucher (฿1,000 unless said) and pays for it: the voucher, its code and the bill. */
  const sell = async (sale: Sale = {}) => {
    const { orderId, lineId } = await owner.mutation(addToOrder, { item: { amount: 1_000_00 }, ...sale });
    await pay(orderId);
    const issued = (await t.run(ctx => ctx.db.query('vouchers').collect())).find(row => row.source.kind === 'sale' && row.source.lineId === lineId)!;
    return { orderId, lineId, voucherId: issued._id, code: await codeOf(issued._id) };
  };
  const enter = (orderId: Id<'orders'>, code: string, who: Staff = owner) => who.mutation(enterCode, { orderId, code });
  const change = async (voucherId: Id<'vouchers'>, edit: Edit, who: Staff = owner) => who.mutation(adjust, {
    target: { targetType: 'voucher', targetId: voucherId }, ...edit, expectedRevision: (await voucher(voucherId)).revision,
    clientKey: `voucher-edit-${++keys}`, reasonCode: 'guestRequest',
  });
  const returnLine = async (orderId: Id<'orders'>, lineId: Id<'orderLines'>, mistakenSale = false, who: Staff = owner) => {
    const { order } = await view(orderId);
    return await who.mutation(api.pos.commands.returnItems.authorize, {
      orderId, parts: [{ kind: 'line', lineId, units: 1 }], clientKey: `voucher-return-${++keys}`, reason: 'Guest return', tillId, ...(mistakenSale ? { mistakenSale } : {}),
      expectedRevision: order.revision, expectedCorrectionRevision: order.correctionRevision ?? 0,
    });
  };
  const voidBill = (orderId: Id<'orders'>) => owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, {
    orderId, expectedCorrectionRevision: 0, idempotencyKey: `voucher-void-${++keys}`, reason: 'Entered by mistake',
  });
  const cashierMay = (rules: Partial<typeof DEFAULT_CASHIER_RULES>) => t.run(async ctx => {
    await ctx.db.insert('cashierRules', { key: 'default', ...DEFAULT_CASHIER_RULES, ...rules, revision: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
  });
  const selling = (vouchers: 'off' | 'managers' | 'everyone') => t.run(async ctx => {
    const row = (await ctx.db.query('commerceSettings').first())!;
    await ctx.db.patch(row._id, { saleSwitches: { ...row.saleSwitches, vouchers }, revision: row.revision + 1 });
  });
  const at = (time: number) => { vi.setSystemTime(time); };
  return {
    t, owner, manager, cashier, branches, tillId, view, guest, bill, voucher, codeOf, entries, start, arm, record, settle, pay, sell, enter, change, returnLine, voidBill, cashierMay, selling, at,
    sheet: (voucherId: Id<'vouchers'>, who: Staff = owner) => who.query(detail, { voucherId }),
    slip: (voucherId: Id<'vouchers'>, who: Staff = owner) => who.mutation(openSlip, { voucherId }),
    lookUp: (code: string, who: Staff = owner) => who.mutation(find, { code }),
    onBill: async (orderId: Id<'orders'>, who: Staff = owner) => (await who.query(onOrder, { orderId }))!,
  };
}
