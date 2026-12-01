// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { resolveCommerceSettings } from './commerce/model';
import { orderNetPaid } from './pos/private/orderNet';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { resortTodayIso } from './shared/time';
import { DEFAULT_CASHIER_RULES } from './shared/staffTypes';

const modules = import.meta.glob('./**/*.ts');
const start = api.pos.commands.startPaymentAttempt.startPaymentAttempt;
const arm = api.pos.commands.armPaymentLeg.armPaymentLeg;
const record = api.pos.commands.recordPaymentLeg.recordPaymentLeg;
const settle = api.pos.commands.settleOrder.settlePaymentAttempt;
const DEVICE = 'test-payment-device-credit';
const TAB = 'test-payment-tab-credit-aa';
const { saleSwitches: _switches, paymentsMode: _mode, revision: settingsRevision, ...terms } = resolveCommerceSettings(null);
void _switches;
void _mode;

afterEach(() => { vi.restoreAllMocks(); });

/**
 * Checkout on the new payments (attempts), one till acknowledged, with the `credit` switch as given.
 * The owner works the till; amounts are satang.
 */
async function setup(credit: 'off' | 'everyone' = 'everyone') {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner', name: 'Desk Owner' });
  const branchId = await t.run(ctx => seedTestBranch(ctx));
  await t.run(ctx => ctx.db.insert('commerceSettings', {
    key: 'default', ...resolveCommerceSettings(null), paymentsMode: 'attempts',
    saleSwitches: { products: 'off', vouchers: 'off', sessionPackages: 'off', mixedPackages: 'off', ...(credit === 'off' ? {} : { credit }) },
  }));
  const { tillId } = await owner.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey: DEVICE, loadedMode: 'attempts', loadedRevision: 0 });
  const load = { tillId, deviceKey: DEVICE, loadedMode: 'attempts' as const, loadedRevision: 0 };
  const create = (name: string) => owner.mutation(api.pos.customers.createCustomer, { name });
  let keys = 0;
  /** A new order for the payer with one extra (`price` satang, `qty` of them). */
  const order = async (customerId: Id<'customers'> | undefined, price: number, qty = 1) => {
    const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { ...(customerId ? { customerId } : {}), item: { kind: 'extra', name: 'Spa oil', price } });
    for (let n = 1; n < qty; n++) await owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Spa oil', price } });
    return orderId;
  };
  const view = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  /** Starts a payment: the rest of the bill by card, with `credit` satang of credit and any vouchers named. */
  const startPay = async (orderId: Id<'orders'>, extra: { credit?: number; vouchers?: FunctionArgs<typeof start>['vouchers'] } = {}) => {
    const { order: current, totals } = await view(orderId);
    const rest = totals.due - (extra.credit ?? 0) - (extra.vouchers ?? []).reduce((sum, item) => sum + item.paid + item.goodwill, 0);
    return await owner.mutation(start, {
      orderId, tillId, tabKey: TAB, load, clientKey: `credit-attempt-${++keys}`, expectedRevision: current.revision, expectedDue: totals.due,
      businessDate: resortTodayIso(), customers: current.customerId ? [{ customerId: current.customerId, revision: (await t.run(ctx => ctx.db.get(current.customerId!)))!.revision ?? 0 }] : [],
      vouchers: extra.vouchers ?? [], legs: rest > 0 ? [{ key: `card-${keys}`, method: 'card' as const, amount: rest }] : [],
      ...(extra.credit ? { credit: { amount: extra.credit } } : {}),
    });
  };
  /** Pays the order: credit first if given, the rest by card, and settles. */
  const pay = async (orderId: Id<'orders'>, credit?: number) => {
    const started = await startPay(orderId, { credit });
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey: TAB };
    for (const leg of started.attempt.legs) {
      await owner.mutation(arm, { ...attempt, load, legKey: leg.key });
      await owner.mutation(record, { ...attempt, legKey: leg.key, outcome: 'taken' });
    }
    return await owner.mutation(settle, attempt);
  };
  const topUp = (orderId: Id<'orders'>, amount: number) => owner.mutation(api.pos.checkoutCredit.addCreditTopUp, { orderId, amount });
  const accounts = (customerId: Id<'customers'>) => t.run(ctx => ctx.db.query('vouchers')
    .withIndex('by_customerId_and_sourceKind_and_branchId', q => q.eq('customerId', customerId).eq('source.kind', 'credit')).collect());
  const payerCredit = (orderId: Id<'orders'>) => owner.query(api.pos.checkoutCredit.payerCredit, { orderId });
  /** A credit account for the customer, inserted as Checkout keeps one (for merges and other branches). */
  const account = (ctx: MutationCtx, customerId: Id<'customers'>, fields: Partial<Doc<'vouchers'>> = {}) => ctx.db.insert('vouchers', {
    faceValue: 0, paidBalance: 0, goodwillBalance: 0, issuedExpiresAt: null, effectiveExpiresAt: null, status: 'active',
    branchId, customerId, source: { kind: 'credit' }, revision: 0, settingsRevision, terms, ...fields,
  });
  return { t, owner, branchId, tillId, create, order, view, startPay, pay, topUp, accounts, payerCredit, account };
}

describe('prepaid credit at Checkout, switch on', () => {
  it('tops up, spends, returns part of a credit-paid bill to credit, and voids an unspent top-up', async () => {
    const s = await setup();
    const mia = await s.create('Mia');

    // 1. A top-up sale: ฿1,000 of credit beside a ฿600 extra, all by card.
    const first = await s.order(mia, 60000);
    const { lineId: topUpLine } = await s.topUp(first, 100000);
    expect(await s.pay(first)).toMatchObject({ status: 'settled' });
    const [account] = await s.accounts(mia);
    expect(account).toMatchObject({ paidBalance: 100000, goodwillBalance: 0, faceValue: 100000, branchId: s.branchId, effectiveExpiresAt: null });
    expect(await s.t.run(ctx => ctx.db.query('voucherEntries').withIndex('by_sourceKey', q => q.eq('sourceKey', `topup:${topUpLine}`)).unique()))
      .toMatchObject({ kind: 'issue', before: { paid: 0, goodwill: 0 }, after: { paid: 100000, goodwill: 0 } });
    // Customer value (3a): the top-up is spend when paid.
    expect(await s.t.run(async ctx => (await orderNetPaid(ctx, (await ctx.db.get(first))!)).amount)).toBe(160000);

    // 2. Spend: two ฿200 oils, ฿400 of credit and nothing else.
    const second = await s.order(mia, 20000, 2);
    expect(await s.payerCredit(second)).toEqual({ available: 100000, merging: false });
    expect(await s.pay(second, 40000)).toMatchObject({ status: 'settled' });
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 60000 });
    const receipt = await s.view(second);
    expect(receipt.creditPayments).toEqual([{ _id: expect.any(String), amount: 40000 }]);
    expect(receipt.voucherPayments).toBeUndefined();
    // No account id anywhere on the receipt (payments, rows' frozen tender cells, payment record).
    expect(JSON.stringify(receipt)).not.toContain(account._id);
    // Credit isn't cash: it adds nothing to spend (3a) and no payment method row.
    expect(await s.t.run(async ctx => (await orderNetPaid(ctx, (await ctx.db.get(second))!)).amount)).toBe(0);
    expect(receipt.payments).toEqual([]);

    // 3. A partial return of the credit-paid bill: one oil goes back to the same credit.
    const oil = receipt.lines[0];
    const returned = await s.owner.mutation(api.pos.commands.returnItems.authorize, {
      orderId: second, parts: [{ kind: 'line', lineId: oil._id, units: 1 }], clientKey: 'return-oil', reason: 'Guest return', tillId: s.tillId,
      expectedRevision: receipt.order.revision, expectedCorrectionRevision: 0,
    });
    expect(returned).toMatchObject({ status: 'completed', voucherCredits: [], creditReturns: [{ paid: 20000, goodwill: 0 }] });
    expect(JSON.stringify(returned)).not.toContain(account._id);
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 80000 });

    // 4. Void an unspent top-up: a second ฿500 top-up, voided as never received.
    const third = await s.order(mia, 10000);
    await s.topUp(third, 50000);
    await s.pay(third);
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 130000 });
    const voidThird = (orderId: Id<'orders'>, key: string) => s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, {
      orderId, expectedCorrectionRevision: 0, idempotencyKey: key, reason: 'Entered by mistake',
    });
    await voidThird(third, 'void-third-1');
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 80000 });

    // 5. The first top-up was partly spent: it can't be voided any more.
    await expect(voidThird(first, 'void-first-1')).rejects.toMatchObject({ data: { message: 'Credit already used.' } });
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 80000 });
  });

  it('refunds an unspent top-up to the original payment only with a manager, never more than is left', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const sale = await s.order(mia, 10000);
    const { lineId } = await s.topUp(sale, 50000);
    await s.pay(sale);
    // ฿300 of the ฿500 is spent on another bill.
    const spend = await s.order(mia, 30000);
    await s.pay(spend, 30000);
    const view = await s.view(sale);
    const args = {
      orderId: sale, parts: [{ kind: 'line' as const, lineId, units: 1 }], clientKey: 'refund-topup', reason: 'Guest leaving',
      tillId: s.tillId, expectedRevision: view.order.revision, expectedCorrectionRevision: 0,
    };
    const cashierToken = 'cashier';
    await s.t.run(async ctx => ctx.db.insert('staffGrants', {
      branchIds: [s.branchId], role: 'cashier', email: 'cashier@example.com', tokenIdentifier: cashierToken, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    }));
    // Cashiers may refund on their own here; refunding credit still needs a manager.
    await s.t.run(ctx => ctx.db.insert('cashierRules', { key: 'default', ...DEFAULT_CASHIER_RULES, refund: 'cashier', revision: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' }));
    const cashier = s.t.withIdentity({ tokenIdentifier: cashierToken, email: 'cashier@example.com', emailVerified: true });
    await expect(cashier.mutation(api.pos.commands.returnItems.authorize, { ...args, clientKey: 'refund-topup-cashier' }))
      .rejects.toMatchObject({ data: { code: 'RETURN_MANAGER_REQUIRED', message: 'Ask a manager to refund credit.' } });
    const refund = await s.owner.mutation(api.pos.commands.returnItems.authorize, args);
    expect(refund).toMatchObject({ status: 'authorized', destinations: [{ kind: 'external', method: 'card', amount: 20000 }] });
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 0, status: 'active' });
  });

  it("refuses a bill whose payer doesn't own the credit, at another branch, or once its credit was spent", async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const bob = await s.create('Bob');
    await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 50000, faceValue: 50000 }));
    // Bob's bill can't spend Mia's credit: the server only finds the payer's own.
    const bobs = await s.order(bob, 20000);
    expect(await s.startPay(bobs, { credit: 20000 })).toMatchObject({ status: 'refused', code: 'credit_changed' });
    // No payer: nobody's credit.
    const nobody = await s.order(undefined, 20000);
    expect(await s.payerCredit(nobody)).toBeNull();
    expect(await s.startPay(nobody, { credit: 20000 })).toMatchObject({ status: 'refused', code: 'credit_payer_required' });
    // Credit held at another branch isn't spendable here.
    const other = await s.t.run(ctx => seedTestBranch(ctx, 'other-branch'));
    const kim = await s.create('Kim');
    await s.t.run(ctx => s.account(ctx, kim, { branchId: other, paidBalance: 50000, faceValue: 50000 }));
    const kims = await s.order(kim, 20000);
    expect(await s.payerCredit(kims)).toEqual({ available: 0, merging: false });
    expect(await s.startPay(kims, { credit: 20000 })).toMatchObject({ status: 'refused', code: 'credit_changed' });
    // More than the payer holds.
    const mias = await s.order(mia, 80000);
    expect(await s.startPay(mias, { credit: 60000 })).toMatchObject({ status: 'refused', code: 'credit_changed' });
  });

  it('refuses a credit account named by id, even by its own payer', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const id = await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 50000, faceValue: 50000 }));
    const bill = await s.order(mia, 20000);
    expect(await s.startPay(bill, { vouchers: [{ voucherId: id, paid: 20000, goodwill: 0 }] })).toMatchObject({ status: 'refused', code: 'voucher_changed' });
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 50000, revision: 0 });
  });

  it("waits while the payer's profiles are being merged", async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const old = await s.create('Mia old');
    await s.t.run(async ctx => {
      await s.account(ctx, mia, { paidBalance: 50000, faceValue: 50000 });
      await ctx.db.insert('customerMergeJobs', { sourceId: old, destinationId: mia, reason: 'Same guest', actor: 'owner@example.com', status: 'running', movedOrders: 0, movedBookings: 0, createdAt: 1, updatedAt: 1,
        before: { sourceId: old, destinationId: mia, source: { name: 'Mia old' }, destination: { name: 'Mia' } } });
    });
    const bill = await s.order(mia, 20000);
    expect(await s.payerCredit(bill)).toEqual({ available: 0, merging: true });
    expect(await s.startPay(bill, { credit: 20000 })).toMatchObject({ status: 'refused', code: 'credit_merging' });
  });

  it('draws from two accounts after a merge, primary first, each spend once', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    // The primary (oldest) and an emptied account refilled by a later refund.
    const [primary, second] = await s.t.run(async ctx => [
      await s.account(ctx, mia, { paidBalance: 30000, faceValue: 30000 }),
      await s.account(ctx, mia, { paidBalance: 20000, faceValue: 20000 }),
    ]);
    const bill = await s.order(mia, 45000);
    expect(await s.payerCredit(bill)).toEqual({ available: 50000, merging: false });
    expect(await s.pay(bill, 45000)).toMatchObject({ status: 'settled' });
    const after = await s.t.run(async ctx => [(await ctx.db.get(primary))!.paidBalance, (await ctx.db.get(second))!.paidBalance]);
    expect(after).toEqual([0, 5000]);
    const payments = await s.t.run(ctx => ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', bill)).collect());
    expect(payments.map(row => [row.method, row.amount])).toEqual([['voucher', 30000], ['voucher', 15000]]);
    const receipt = await s.view(bill);
    expect(receipt.creditPayments?.map(item => item.amount)).toEqual([30000, 15000]);
    expect(JSON.stringify(receipt)).not.toContain(primary);
    expect(JSON.stringify(receipt)).not.toContain(second);
  });

  it('spends adjusted credit first as a discount, never as customer spend', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 10000, goodwillBalance: 5000, faceValue: 10000 }));
    const bill = await s.order(mia, 15000);
    expect(await s.pay(bill, 15000)).toMatchObject({ status: 'settled' });
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 0, goodwillBalance: 0 });
    const receipt = await s.view(bill);
    expect(receipt.creditPayments?.map(item => item.amount)).toEqual([10000]);
    expect(receipt.lines[0].goodwillDiscount).toBe(5000);
  });
});

describe('prepaid credit at Checkout, switch off (the default)', () => {
  it('changes nothing: no credit to read or add, credit refused, and an ordinary sale settles as before', async () => {
    const s = await setup('off');
    const mia = await s.create('Mia');
    await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 50000, faceValue: 50000 }));
    const bill = await s.order(mia, 20000);
    expect(await s.payerCredit(bill)).toBeNull();
    await expect(s.topUp(bill, 10000)).rejects.toThrow('Credit is switched off at this till.');
    expect(await s.startPay(bill, { credit: 20000 })).toMatchObject({ status: 'refused', code: 'sale_disabled' });
    expect(await s.pay(bill)).toMatchObject({ status: 'settled' });
    const receipt = await s.view(bill);
    expect(receipt.creditPayments).toBeUndefined();
    expect(receipt.payments.map(row => [row.method, row.amount])).toEqual([['card', 20000]]);
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 50000, revision: 0 });
    const attempt = await s.t.run(ctx => ctx.db.query('paymentAttempts').collect());
    expect(attempt[attempt.length - 1]?.reviewedRequest.credit).toBeUndefined();
  });
});
