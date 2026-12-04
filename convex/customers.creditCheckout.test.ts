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
  /** Starts a payment with `credit` and the rest by card, takes the card part, and asks to swap: a recovery follows. */
  const takenThenSwap = async (orderId: Id<'orders'>, credit: number) => {
    const started = await startPay(orderId, { credit });
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey: TAB };
    for (const leg of started.attempt.legs) {
      await owner.mutation(arm, { ...attempt, load, legKey: leg.key });
      await owner.mutation(record, { ...attempt, legKey: leg.key, outcome: 'taken' });
    }
    await owner.mutation(api.pos.commands.recoverPaymentAttempt.beginPaymentSwap, { ...attempt, expectedRevision: (await view(orderId)).order.revision });
    return attempt;
  };
  /** What recovery says now for the order as it stands. */
  const recovery = async (attempt: { attemptId: Id<'paymentAttempts'>; ownerRevision: number; tillId: string; tabKey: string }, orderId: Id<'orders'>) => {
    const current = (await view(orderId)).order;
    const customers = current.customerId ? [{ customerId: current.customerId, revision: (await t.run(ctx => ctx.db.get(current.customerId!)))!.revision ?? 0 }] : [];
    return await owner.mutation(api.pos.commands.recoverPaymentAttempt.previewPaymentRecovery, { ...attempt, expectedRevision: current.revision, customers, vouchers: [] });
  };
  const setSwitch = (credit: 'off' | 'everyone') => t.run(async ctx => {
    const row = (await ctx.db.query('commerceSettings').first())!;
    await ctx.db.patch(row._id, { saleSwitches: { ...row.saleSwitches, credit }, revision: row.revision + 1 });
  });
  return { t, owner, branchId, tillId, load, tab: TAB, create, order, view, startPay, pay, topUp, accounts, payerCredit, account, takenThenSwap, recovery, setSwitch };
}

describe('prepaid credit at Checkout, switch on', () => {
  it('applies goodwill only to the other items and keeps paid credit available for a membership', async () => {
    const s = await setup();
    const guest = await s.create('Membership guest');
    const accountId = await s.t.run(async ctx => {
      const settings = (await ctx.db.query('commerceSettings').first())!;
      await ctx.db.patch(settings._id, { saleSwitches: { ...settings.saleSwitches, memberships: 'everyone' } });
      return await s.account(ctx, guest, { faceValue: 30000, paidBalance: 10000, goodwillBalance: 20000 });
    });
    const planId = await s.owner.mutation(api.pos.memberships.createPlan, {
      name: 'Gold', price: 10000, durationMonths: 12, discountPercent: 1000, categories: ['extras'],
    });
    const orderId = await s.order(guest, 1000);
    const { lineId } = await s.owner.mutation(api.pos.memberships.addMembershipSale, { orderId, planId });
    expect(await s.pay(orderId, 11000)).toMatchObject({ status: 'settled' });
    const receipt = await s.view(orderId);
    expect(receipt.lines.find(line => line._id === lineId)?.saleSnapshot).toMatchObject({
      paidShare: 10000, goodwillDiscounts: [],
    });
    expect(receipt.lines.find(line => line._id !== lineId)?.saleSnapshot).toMatchObject({
      paidShare: 0, goodwillDiscounts: [{ amount: 1000 }],
    });
    expect(await s.t.run(ctx => ctx.db.get(accountId))).toMatchObject({ paidBalance: 0, goodwillBalance: 19000 });
  });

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
    expect(await s.payerCredit(second)).toMatchObject({ available: 100000, merging: false });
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
    expect(await s.payerCredit(kims)).toMatchObject({ available: 0, merging: false });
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
    expect(await s.payerCredit(bill)).toMatchObject({ available: 0, merging: true });
    expect(await s.startPay(bill, { credit: 20000 })).toMatchObject({ status: 'refused', code: 'credit_merging' });
  });

  it('spends from the one funded account: a second account is never drawn from', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    // Only the primary (oldest) account is spent from; credit restored elsewhere is folded into it first.
    const [primary, second] = await s.t.run(async ctx => [
      await s.account(ctx, mia, { paidBalance: 30000, faceValue: 30000 }),
      await s.account(ctx, mia, { paidBalance: 20000, faceValue: 20000 }),
    ]);
    const bill = await s.order(mia, 45000);
    expect(await s.payerCredit(bill)).toMatchObject({ available: 30000, merging: false });
    expect(await s.startPay(bill, { credit: 45000 })).toMatchObject({ status: 'refused', code: 'credit_changed' });
    expect(await s.pay(bill, 30000)).toMatchObject({ status: 'settled' });
    const after = await s.t.run(async ctx => [(await ctx.db.get(primary))!.paidBalance, (await ctx.db.get(second))!.paidBalance]);
    expect(after).toEqual([0, 20000]);
    const receipt = await s.view(bill);
    expect(receipt.creditPayments?.map(item => item.amount)).toEqual([30000]);
    expect(JSON.stringify(receipt)).not.toContain(primary);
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

describe('prepaid credit at Checkout, fix round 1', () => {
  it('returns two top-ups on one receipt for at most what the account holds, debited once', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const sale = await s.order(mia, 10000);
    const one = await s.topUp(sale, 50000);
    const two = await s.topUp(sale, 50000);
    await s.pay(sale);
    // ฿700 of the ฿1,000 is spent elsewhere: ฿300 is left.
    await s.pay(await s.order(mia, 70000), 70000);
    const receipt = await s.view(sale);
    const refund = await s.owner.mutation(api.pos.commands.returnItems.authorize, {
      orderId: sale, parts: [{ kind: 'line', lineId: one.lineId, units: 1 }, { kind: 'line', lineId: two.lineId, units: 1 }],
      clientKey: 'refund-both', reason: 'Guest leaving', tillId: s.tillId, expectedRevision: receipt.order.revision, expectedCorrectionRevision: 0,
    });
    const paidOut = refund.destinations.reduce((sum, item) => sum + (item.kind === 'external' ? item.amount : 0), 0);
    expect(paidOut).toBe(30000);
    const [account] = await s.accounts(mia);
    expect(account.paidBalance).toBe(0);
    const revokes = await s.t.run(ctx => ctx.db.query('voucherEntries').withIndex('by_voucherId_and_kind', q => q.eq('voucherId', account._id).eq('kind', 'revoke')).collect());
    expect(revokes.map(entry => [entry.before.paid, entry.after.paid])).toEqual([[30000, 0]]);
    expect(revokes[0].before.paid - revokes[0].after.paid).toBe(paidOut);
  });

  it("gives a cashier no credit at a branch outside their grant: no quote, no top-up, no spend", async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 50000, faceValue: 50000 }));
    const other = await s.t.run(ctx => seedTestBranch(ctx, 'other-branch'));
    await s.t.run(ctx => ctx.db.insert('staffGrants', {
      branchIds: [other], role: 'cashier', email: 'cashier@example.com', tokenIdentifier: 'cashier', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    }));
    const cashier = s.t.withIdentity({ tokenIdentifier: 'cashier', email: 'cashier@example.com', emailVerified: true });
    const bill = await s.order(mia, 20000);
    // The order has no stock branch: it sells at the default branch, which isn't the cashier's.
    expect(await cashier.query(api.pos.checkoutCredit.payerCredit, { orderId: bill })).toBeNull();
    await expect(cashier.mutation(api.pos.checkoutCredit.addCreditTopUp, { orderId: bill, amount: 10000 })).rejects.toThrow("You don't have access to this branch.");
    const { order: current, totals } = await s.view(bill);
    const started = await cashier.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId: bill, tillId: s.tillId, tabKey: s.tab, load: s.load, clientKey: 'cashier-credit', expectedRevision: current.revision, expectedDue: totals.due,
      businessDate: resortTodayIso(), customers: [{ customerId: mia, revision: 0 }], vouchers: [], legs: [], credit: { amount: 20000 },
    });
    expect(started).toMatchObject({ status: 'refused', code: 'BRANCH_FORBIDDEN' });
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 50000, revision: 0 });
  });

  it("never spends a relinked payer's credit: recovery drops Alice's credit and collects it another way", async () => {
    const s = await setup();
    const alice = await s.create('Alice');
    const bob = await s.create('Bob');
    // Both hold the same credit, so only the binding to the reviewed payer can tell them apart.
    const [aliceAccount, bobAccount] = await s.t.run(async ctx => [
      await s.account(ctx, alice, { paidBalance: 30000, faceValue: 30000 }),
      await s.account(ctx, bob, { paidBalance: 30000, faceValue: 30000 }),
    ]);
    const bill = await s.order(alice, 50000);
    const attempt = await s.takenThenSwap(bill, 30000);
    await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: bill, customerId: bob, swapOwner: { tillId: s.tillId, tabKey: s.tab } });
    expect(await s.recovery(attempt, bill)).toMatchObject({ status: 'recovery', balance: 30000, credit: null, next: 'collect' });
    const balances = await s.t.run(async ctx => [(await ctx.db.get(aliceAccount))!.paidBalance, (await ctx.db.get(bobAccount))!.paidBalance]);
    expect(balances).toEqual([30000, 30000]);
  });

  it('drops credit from a recovery once credit is switched off, and asks for the missing amount', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 30000, faceValue: 30000 }));
    const bill = await s.order(mia, 50000);
    const attempt = await s.takenThenSwap(bill, 30000);
    expect(await s.recovery(attempt, bill)).toMatchObject({ status: 'recovery', balance: 0, credit: { paid: 30000, goodwill: 0 } });
    await s.setSwitch('off');
    expect(await s.recovery(attempt, bill)).toMatchObject({ status: 'recovery', balance: 30000, credit: null, next: 'collect' });
  });

  it('refunds and voids an unused top-up after its profile was merged into one with an older account, up to the top-up', async () => {
    const s = await setup();
    const kept = await s.create('Mia');
    const old = await s.create('Mia old');
    // The kept profile's account is older, so the merge folds into it.
    await s.t.run(ctx => s.account(ctx, kept, { goodwillBalance: 10000 }));
    const refundable = await s.order(old, 10000);
    const { lineId } = await s.topUp(refundable, 15000);
    await s.pay(refundable);
    const voidable = await s.order(old, 10000);
    await s.topUp(voidable, 15000);
    await s.pay(voidable);
    await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: old, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-old-kept' });
    const [primary] = await s.accounts(kept);
    expect(primary).toMatchObject({ paidBalance: 30000, goodwillBalance: 10000 });
    const receipt = await s.view(refundable);
    const refund = await s.owner.mutation(api.pos.commands.returnItems.authorize, {
      orderId: refundable, parts: [{ kind: 'line', lineId, units: 1 }], clientKey: 'refund-merged', reason: 'Guest leaving',
      tillId: s.tillId, expectedRevision: receipt.order.revision, expectedCorrectionRevision: 0,
    });
    expect(refund.destinations).toEqual([expect.objectContaining({ kind: 'external', amount: 15000 })]);
    // The card refund is given back, which finishes the return and releases the credit.
    await s.owner.mutation(api.pos.commands.returnItems.recordPayout, { returnId: refund.returnId, operatorRevision: refund.operatorRevision, tillId: s.tillId, destinationKey: 'external:1', outcome: 'given' });
    await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId: voidable, expectedCorrectionRevision: 0, idempotencyKey: 'void-merged', reason: 'Entered by mistake' });
    expect((await s.accounts(kept))[0]).toMatchObject({ _id: primary._id, paidBalance: 0, goodwillBalance: 10000 });
  });

  it('names no credit account in either reader: credit-paid rows (a product too), a refund to credit and a void', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 100000, faceValue: 100000 }));
    const [id] = (await s.accounts(mia)).map(account => account._id);
    // A credit-paid bill with a returned row (a refund to credit).
    const returned = await s.order(mia, 20000, 2);
    await s.pay(returned, 40000);
    const view = await s.view(returned);
    await s.owner.mutation(api.pos.commands.returnItems.authorize, {
      orderId: returned, parts: [{ kind: 'line', lineId: view.lines[0]._id, units: 1 }], clientKey: 'return-credit', reason: 'Guest return',
      tillId: s.tillId, expectedRevision: view.order.revision, expectedCorrectionRevision: 0,
    });
    // A credit-paid bill voided as never received (a restoration to credit).
    const voided = await s.order(mia, 20000);
    await s.pay(voided, 20000);
    await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId: voided, expectedCorrectionRevision: 0, idempotencyKey: 'void-credit', reason: 'Entered by mistake' });
    // A credit-paid product: its content's own tender cells name the funding account.
    await s.t.run(async ctx => {
      const line = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', returned)).first())!;
      const snapshot = line.saleSnapshot!;
      await ctx.db.patch(line._id, { saleSnapshot: { ...snapshot, contents: [{ contentKey: 'product', label: 'Spa oil', units: 2, vatProfile: 'standard', paidShare: 40000, vatBase: 40000,
        tenderCells: [{ kind: 'voucher', voucherId: id, amount: 40000 }], returnedUnits: 0, returnedAmount: 0 }] } });
    });
    const page = { numItems: 20, cursor: null };
    for (const orderId of [returned, voided]) {
      const readers = [
        await s.owner.query(api.pos.orders.getOrder, { orderId }),
        await s.owner.query(api.pos.orderHistoryPages.corrections, { orderId, paginationOpts: page }),
        await s.owner.query(api.pos.orderHistoryPages.orderRefunds, { orderId, paginationOpts: page }),
      ];
      for (const read of readers) expect(JSON.stringify(read)).not.toContain(id);
    }
    const refunds = await s.owner.query(api.pos.orderHistoryPages.orderRefunds, { orderId: returned, paginationOpts: page });
    expect(refunds.page.some(row => 'credit' in row && row.credit)).toBe(true);
    const corrections = await s.owner.query(api.pos.orderHistoryPages.corrections, { orderId: voided, paginationOpts: page });
    expect(corrections.page[0].voucherRestorations).toEqual([{ credit: true, paid: 20000, goodwill: 0 }]);
  });
});

describe('prepaid credit at Checkout, fix round 2', () => {
  /** A staff grant and its signed-in client. */
  async function staff(s: Awaited<ReturnType<typeof setup>>, token: string, role: 'cashier' | 'manager', branchIds: Id<'branches'>[]) {
    await s.t.run(ctx => ctx.db.insert('staffGrants', {
      branchIds, role, email: `${token}@example.com`, tokenIdentifier: token, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    }));
    return s.t.withIdentity({ tokenIdentifier: token, email: `${token}@example.com`, emailVerified: true });
  }
  const swap = { tillId: '', tabKey: 'test-payment-tab-credit-aa' };

  it('cuts carried credit back to a cheaper replacement, or drops it once the card already covers the bill', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const account = await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 50000, faceValue: 50000 }));
    // ฿500: ฿300 credit, ฿200 card taken; then the item is swapped for a ฿250 one.
    const bill = await s.order(mia, 50000);
    const attempt = await s.takenThenSwap(bill, 30000);
    const owner = { ...swap, tillId: s.tillId };
    await s.owner.mutation(api.pos.commands.removeLine.removeLine, { lineId: (await s.view(bill)).lines[0]._id, swapOwner: owner });
    const added = await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId: bill, swapOwner: owner, item: { kind: 'extra', name: 'Spa oil', price: 25000 } });
    expect(await s.recovery(attempt, bill)).toMatchObject({ status: 'recovery', balance: 0, credit: { paid: 5000, goodwill: 0 }, next: 'finish' });
    // Swapped again for ฿150: the ฿200 card covers it, so credit drops out and ฿50 goes back.
    await s.owner.mutation(api.pos.commands.removeLine.removeLine, { lineId: added.lineId!, swapOwner: owner });
    await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId: bill, swapOwner: owner, item: { kind: 'extra', name: 'Spa oil', price: 15000 } });
    expect(await s.recovery(attempt, bill)).toMatchObject({ status: 'recovery', balance: -5000, credit: null, next: 'give_back' });
    expect(await s.t.run(ctx => ctx.db.get(account))).toMatchObject({ paidBalance: 50000, revision: 0 });
  });

  it('keeps the reviewed credit allocation when recovering a cheaper bill after taking three tenders', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const account = await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 30000, faceValue: 30000, goodwillBalance: 30000 }));
    const bill = await s.order(mia, 60000);
    const current = (await s.view(bill)).order;
    const customers = [{ customerId: mia, revision: 0 }];
    const legs = [
      { key: 'card', method: 'card' as const, amount: 10000 },
      { key: 'qr', method: 'promptpay' as const, amount: 10000 },
      { key: 'transfer', method: 'transfer' as const, amount: 10000 },
    ];
    const started = await s.owner.mutation(start, {
      orderId: bill, tillId: s.tillId, tabKey: s.tab, load: s.load, clientKey: 'recovery-three-legs',
      expectedRevision: current.revision, expectedDue: 60000, businessDate: resortTodayIso(),
      customers, vouchers: [], legs, credit: { amount: 30000 },
    });
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId: s.tillId, tabKey: s.tab };
    for (const leg of legs) {
      await s.owner.mutation(arm, { ...attempt, load: s.load, legKey: leg.key });
      await s.owner.mutation(record, { ...attempt, legKey: leg.key, outcome: 'taken' });
    }
    await s.owner.mutation(api.pos.commands.recoverPaymentAttempt.beginPaymentSwap, { ...attempt, expectedRevision: current.revision });
    const swapOwner = { tillId: s.tillId, tabKey: s.tab };
    await s.owner.mutation(api.pos.commands.removeLine.removeLine, { lineId: (await s.view(bill)).lines[0]._id, swapOwner });
    await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId: bill, swapOwner, item: { kind: 'extra', name: 'Spa oil', price: 40000 } });
    // The smaller amount was originally all goodwill. Paid credit must stay untouched.
    await s.t.run(ctx => ctx.db.patch(account, { goodwillBalance: 0, revision: 1 }));
    expect(await s.recovery(attempt, bill)).toMatchObject({ status: 'recovery', balance: 10000, credit: null, next: 'collect' });
    const recovered = await s.owner.mutation(api.pos.commands.recoverPaymentAttempt.startPaymentRecovery, {
      ...attempt, expectedRevision: (await s.view(bill)).order.revision, customers, vouchers: [],
      clientKey: 'recover-three-legs', legs: [{ key: 'card-rest', method: 'card', amount: 10000 }],
    });
    if (recovered.status !== 'ready') throw new Error(JSON.stringify(recovered));
    const child = { ...attempt, attemptId: recovered.attempt.attemptId, ownerRevision: recovered.attempt.ownerRevision };
    await s.owner.mutation(arm, { ...child, load: s.load, legKey: 'card-rest' });
    await s.owner.mutation(record, { ...child, legKey: 'card-rest', outcome: 'taken' });
    expect(await s.owner.mutation(settle, child)).toMatchObject({ status: 'settled' });
    expect(await s.t.run(ctx => ctx.db.get(account))).toMatchObject({ paidBalance: 30000, goodwillBalance: 0 });
  });

  it('retains gift voucher funding alongside credit during recovery at a non-default selling branch', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const other = await s.t.run(ctx => seedTestBranch(ctx, 'recovery-branch'));
    const issuingOrder = await s.order(undefined, 10000);
    const issuingLine = (await s.view(issuingOrder)).lines[0]._id;
    const voucherId = await s.t.run(async ctx => {
      await s.account(ctx, mia, { branchId: other, paidBalance: 10000, faceValue: 10000 });
      return await ctx.db.insert('vouchers', {
        faceValue: 10000, paidBalance: 10000, goodwillBalance: 0, issuedExpiresAt: null, effectiveExpiresAt: null,
        status: 'active', branchId: other, source: { kind: 'sale', orderId: issuingOrder, lineId: issuingLine },
        revision: 0, settingsRevision, terms,
      });
    });
    const bill = await s.order(mia, 30000);
    const current = (await s.view(bill)).order;
    const customers = [{ customerId: mia, revision: 0 }];
    const vouchers = [{ voucherId, paid: 10000, goodwill: 0 }];
    const started = await s.owner.mutation(start, {
      orderId: bill, tillId: s.tillId, tabKey: s.tab, load: s.load, clientKey: 'recovery-branch-funding',
      expectedRevision: current.revision, expectedDue: 30000, businessDate: resortTodayIso(),
      customers, vouchers, legs: [{ key: 'card', method: 'card', amount: 10000 }],
      credit: { amount: 10000, customerId: mia, branchId: other },
    });
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId: s.tillId, tabKey: s.tab };
    await s.owner.mutation(arm, { ...attempt, load: s.load, legKey: 'card' });
    await s.owner.mutation(record, { ...attempt, legKey: 'card', outcome: 'taken' });
    await s.owner.mutation(api.pos.commands.recoverPaymentAttempt.beginPaymentSwap, { ...attempt, expectedRevision: current.revision });
    expect(await s.owner.mutation(api.pos.commands.recoverPaymentAttempt.previewPaymentRecovery, {
      ...attempt, expectedRevision: (await s.view(bill)).order.revision, customers, vouchers,
    })).toMatchObject({ status: 'recovery', balance: 0, vouchers, credit: { paid: 10000, goodwill: 0, branchId: other }, next: 'finish' });
  });

  it('pays out an authorized top-up refund after the guest is merged into a profile with an older account', async () => {
    const s = await setup();
    const kept = await s.create('Mia');
    const old = await s.create('Mia old');
    const primary = await s.t.run(ctx => s.account(ctx, kept, { goodwillBalance: 10000 }));
    const sale = await s.order(old, 10000);
    const { lineId } = await s.topUp(sale, 50000);
    await s.pay(sale);
    const [reserved] = await s.accounts(old);
    const receipt = await s.view(sale);
    const refund = await s.owner.mutation(api.pos.commands.returnItems.authorize, {
      orderId: sale, parts: [{ kind: 'line', lineId, units: 1 }], clientKey: 'refund-then-merge', reason: 'Guest leaving',
      tillId: s.tillId, expectedRevision: receipt.order.revision, expectedCorrectionRevision: 0,
    });
    expect(refund.destinations).toEqual([expect.objectContaining({ kind: 'external', amount: 50000 })]);
    // The merge lands between authorization and payout: the reserved account moves without folding.
    await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: old, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-after-refund' });
    expect(await s.t.run(ctx => ctx.db.get(reserved._id))).toMatchObject({ customerId: kept, pendingReturnId: refund.returnId });
    const done = await s.owner.mutation(api.pos.commands.returnItems.recordPayout, { returnId: refund.returnId, operatorRevision: refund.operatorRevision, tillId: s.tillId, destinationKey: 'external:1', outcome: 'given' });
    expect(done).toMatchObject({ status: 'completed' });
    const after = await s.t.run(async ctx => [await ctx.db.get(primary), await ctx.db.get(reserved._id)]);
    expect(after[0]).toMatchObject({ paidBalance: 0, goodwillBalance: 10000 });
    expect(after[1]).toMatchObject({ paidBalance: 0, goodwillBalance: 0, status: 'active' });
    expect(after[1]!.pendingReturnId).toBeUndefined();
  });

  it('sells and returns a standalone top-up at a non-default branch, and keeps it from managers elsewhere', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const other = await s.t.run(ctx => seedTestBranch(ctx, 'other-branch'));
    const cashier = await staff(s, 'cashier', 'cashier', [other]);
    // An empty order started by the top-up itself, for the pending payer, at the cashier's own branch.
    const { orderId } = await cashier.mutation(api.pos.checkoutCredit.addCreditTopUp, { customerId: mia, branchId: other, amount: 40000 });
    const order = (await s.t.run(ctx => ctx.db.get(orderId)))!;
    expect(order).toMatchObject({ customerId: mia, creditBranchId: other });
    expect(order.stockBranchId).toBeUndefined();
    // A stale screen showing another guest, or another branch, never adds to this order.
    const bob = await s.create('Bob');
    await expect(cashier.mutation(api.pos.checkoutCredit.addCreditTopUp, { orderId, customerId: bob, amount: 100 }))
      .rejects.toMatchObject({ data: { code: 'CREDIT_PAYER_CHANGED' } });
    await expect(s.owner.mutation(api.pos.checkoutCredit.addCreditTopUp, { orderId, customerId: mia, branchId: s.branchId, amount: 100 }))
      .rejects.toMatchObject({ data: { code: 'BRANCH_CHANGED' } });
    await s.pay(orderId);
    const [account] = await s.accounts(mia);
    expect(account).toMatchObject({ branchId: other, paidBalance: 40000 });
    // A manager at the default branch only can't see, refund or void it.
    const elsewhere = await staff(s, 'manager', 'manager', [s.branchId]);
    const receipt = await s.view(orderId);
    const selection = {
      orderId, parts: [{ kind: 'line' as const, lineId: receipt.lines[0]._id, units: 1 }], reason: 'Guest leaving',
      tillId: s.tillId, expectedRevision: receipt.order.revision, expectedCorrectionRevision: 0,
    };
    expect(await elsewhere.query(api.pos.orders.getOrder, { orderId })).toBeNull();
    await expect(elsewhere.mutation(api.pos.commands.returnItems.authorize, { ...selection, clientKey: 'refund-elsewhere' }))
      .rejects.toMatchObject({ data: { code: 'RETURN_ORDER_NOT_FOUND' } });
    await expect(elsewhere.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId, expectedCorrectionRevision: 0, idempotencyKey: 'void-elsewhere', reason: 'Entered by mistake' }))
      .rejects.toThrow();
    // A manager at the selling branch can.
    const there = await staff(s, 'there', 'manager', [other]);
    expect(await there.mutation(api.pos.commands.returnItems.authorize, { ...selection, clientKey: 'refund-there' })).toMatchObject({ status: 'authorized' });
  });

  it('keeps a default-branch top-up from a manager whose grant covers only another branch', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const sale = await s.order(mia, 10000);
    const { lineId } = await s.topUp(sale, 30000);
    await s.pay(sale);
    expect((await s.t.run(ctx => ctx.db.get(sale)))!.creditBranchId).toBe(s.branchId);
    const other = await s.t.run(ctx => seedTestBranch(ctx, 'other-branch'));
    const elsewhere = await staff(s, 'manager', 'manager', [other]);
    const receipt = await s.view(sale);
    await expect(elsewhere.mutation(api.pos.commands.returnItems.authorize, {
      orderId: sale, parts: [{ kind: 'line', lineId, units: 1 }], clientKey: 'refund-elsewhere', reason: 'Guest leaving',
      tillId: s.tillId, expectedRevision: receipt.order.revision, expectedCorrectionRevision: 0,
    })).rejects.toMatchObject({ data: { code: 'RETURN_ORDER_NOT_FOUND' } });
    expect((await s.accounts(mia))[0]).toMatchObject({ paidBalance: 30000 });
    expect((await s.accounts(mia))[0].pendingReturnId).toBeUndefined();
  });

  it('binds a spend to the quoted branch and payer, and leaves ordinary orders without a credit branch', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const bob = await s.create('Bob');
    await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 30000, faceValue: 30000 }));
    const other = await s.t.run(ctx => seedTestBranch(ctx, 'other-branch'));
    const bill = await s.order(mia, 20000);
    const quote = (await s.owner.query(api.pos.checkoutCredit.payerCredit, { orderId: bill, branchId: s.branchId }))!;
    expect(quote).toMatchObject({ available: 30000, goodwill: 0, customerId: mia, branchId: s.branchId });
    const { order: current, totals } = await s.view(bill);
    const args = {
      orderId: bill, tillId: s.tillId, tabKey: s.tab, load: s.load, expectedRevision: current.revision, expectedDue: totals.due,
      businessDate: resortTodayIso(), customers: [{ customerId: mia, revision: 0 }], vouchers: [], legs: [],
    };
    expect(await s.owner.mutation(start, { ...args, clientKey: 'credit-bob', credit: { amount: 20000, branchId: s.branchId, customerId: bob } }))
      .toMatchObject({ status: 'refused', code: 'credit_changed' });
    // Nothing pins this order, so the working branch decides: Mia has no credit at the other branch.
    expect(await s.owner.mutation(start, { ...args, clientKey: 'credit-other', credit: { amount: 20000, branchId: other, customerId: mia } }))
      .toMatchObject({ status: 'refused', code: 'credit_changed' });
    const started = await s.owner.mutation(start, { ...args, clientKey: 'credit-here', credit: { amount: 20000, branchId: s.branchId, customerId: mia } });
    expect(started).toMatchObject({ status: 'ready' });
    expect((await s.t.run(ctx => ctx.db.get(bill)))!.creditBranchId).toBe(s.branchId);
    // Cancelled, the spend releases the branch it pinned.
    if (started.status !== 'ready') throw new Error('not started');
    await s.owner.mutation(api.pos.commands.cancelPaymentAttempt.cancelPaymentAttempt, { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId: s.tillId, tabKey: s.tab });
    expect((await s.t.run(ctx => ctx.db.get(bill)))!.creditBranchId).toBeUndefined();
    // An ordinary sale never gets one.
    const plain = await s.order(mia, 10000);
    expect(await s.pay(plain)).toMatchObject({ status: 'settled' });
    expect((await s.t.run(ctx => ctx.db.get(plain)))!.creditBranchId).toBeUndefined();
  });

  it('names no credit account in a cashier\'s return approval, and says what each top-up refunds', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    const sale = await s.order(mia, 10000);
    const one = await s.topUp(sale, 50000);
    const two = await s.topUp(sale, 50000);
    await s.pay(sale);
    await s.pay(await s.order(mia, 70000), 70000);
    const [account] = await s.accounts(mia);
    const cashier = await staff(s, 'cashier', 'cashier', [s.branchId]);
    const receipt = await s.view(sale);
    const selection = {
      orderId: sale, parts: [{ kind: 'line' as const, lineId: one.lineId, units: 1 }, { kind: 'line' as const, lineId: two.lineId, units: 1 }],
      reason: 'Guest leaving', tillId: s.tillId, expectedRevision: receipt.order.revision, expectedCorrectionRevision: 0,
    };
    const asked = await cashier.mutation(api.pos.commands.returnItems.askManager, { ...selection, clientKey: 'ask-refund' });
    const requestId = (asked as { requestId: Id<'staffApprovalRequests'> }).requestId;
    const detail = await s.owner.query(api.pos.staffApprovals.detail, { requestId });
    expect(detail).toMatchObject({ kind: 'returnItems' });
    // The account's revision is still compared, under its table, without its id.
    const refs = (detail as unknown as { revisions: { table: string; id?: string }[] }).revisions;
    expect(refs.some(ref => ref.table === 'vouchers' && ref.id === undefined)).toBe(true);
    expect(JSON.stringify(detail)).not.toContain(account._id);
    // The manager refunds both: ฿300 is left, so the first gives it all and the second nothing.
    const refund = await s.owner.mutation(api.pos.commands.returnItems.authorize, { ...selection, clientKey: 'refund-both' });
    expect(refund.lineAmounts).toEqual([{ lineId: one.lineId, amount: 30000 }, { lineId: two.lineId, amount: 0 }]);
    expect((await s.view(sale)).activeReturn).toMatchObject({ lineAmounts: [{ lineId: one.lineId, amount: 30000 }, { lineId: two.lineId, amount: 0 }] });
  });

  it('keeps credit restored to an account emptied by a merge spendable, however many accounts the merges left', async () => {
    const s = await setup();
    const kept = await s.create('Mia');
    // The kept profile's account is the oldest; four more emptied ones come from earlier merges.
    const primary = await s.t.run(async ctx => {
      const id = await s.account(ctx, kept);
      for (let n = 0; n < 4; n++) await s.account(ctx, kept);
      return id;
    });
    const dup = await s.create('Mia (5)');
    const funding = await s.t.run(ctx => s.account(ctx, dup, { paidBalance: 30000, faceValue: 30000 }));
    const bill = await s.order(dup, 30000);
    await s.pay(bill, 30000);
    await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: dup, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-fifth' });
    expect(await s.t.run(ctx => ctx.db.get(funding))).toMatchObject({ customerId: kept, paidBalance: 0 });
    // The return restores ฿300 to the sixth account; it moves at once to the primary, where Checkout spends.
    const receipt = await s.view(bill);
    await s.owner.mutation(api.pos.commands.returnItems.authorize, {
      orderId: bill, parts: [{ kind: 'line', lineId: receipt.lines[0]._id, units: 1 }], clientKey: 'return-after-merges', reason: 'Guest return',
      tillId: s.tillId, expectedRevision: receipt.order.revision, expectedCorrectionRevision: 0,
    });
    const balances = await s.t.run(async ctx => [(await ctx.db.get(primary))!.paidBalance, (await ctx.db.get(funding))!.paidBalance]);
    expect(balances).toEqual([30000, 0]);
    expect(await s.payerCredit(await s.order(kept, 10000))).toMatchObject({ available: 30000 });
  });

  /**
   * Mia's primary holds a ฿500 top-up whose refund to card is authorized (the primary is held), while
   * a return restores ฿300 to a sixth account a merge emptied. Returns what the paid-out or cancelled
   * refund leaves.
   */
  async function heldPrimaryTakesRestoredCredit(finish: 'payout' | 'cancel') {
    const s = await setup();
    const mia = await s.create('Mia');
    const primary = await s.t.run(async ctx => {
      const id = await s.account(ctx, mia);
      for (let n = 0; n < 4; n++) await s.account(ctx, mia);
      return id;
    });
    const dup = await s.create('Mia (dup)');
    const funding = await s.t.run(ctx => s.account(ctx, dup, { paidBalance: 30000, faceValue: 30000 }));
    const spent = await s.order(dup, 30000);
    await s.pay(spent, 30000);
    await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: dup, destinationId: mia, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-dup' });
    const sale = await s.order(mia, 10000);
    const { lineId } = await s.topUp(sale, 50000);
    await s.pay(sale);
    const receipt = await s.view(sale);
    const refund = await s.owner.mutation(api.pos.commands.returnItems.authorize, {
      orderId: sale, parts: [{ kind: 'line', lineId, units: 1 }], clientKey: 'refund-held', reason: 'Guest leaving',
      tillId: s.tillId, expectedRevision: receipt.order.revision, expectedCorrectionRevision: 0,
    });
    expect(await s.t.run(ctx => ctx.db.get(primary))).toMatchObject({ paidBalance: 0, pendingReturnId: refund.returnId });
    // The ฿300 restored to the emptied sixth account moves into the held primary at once: nothing stays behind.
    const spentReceipt = await s.view(spent);
    await s.owner.mutation(api.pos.commands.returnItems.authorize, {
      orderId: spent, parts: [{ kind: 'line', lineId: spentReceipt.lines[0]._id, units: 1 }], clientKey: 'return-restores', reason: 'Guest return',
      tillId: s.tillId, expectedRevision: spentReceipt.order.revision, expectedCorrectionRevision: 0,
    });
    expect(await s.t.run(async ctx => [(await ctx.db.get(primary))!.paidBalance, (await ctx.db.get(funding))!.paidBalance])).toEqual([30000, 0]);
    // Held, it isn't spendable yet.
    expect(await s.payerCredit(await s.order(mia, 10000))).toMatchObject({ available: 0 });
    const control = { returnId: refund.returnId, operatorRevision: refund.operatorRevision, tillId: s.tillId };
    if (finish === 'payout') await s.owner.mutation(api.pos.commands.returnItems.recordPayout, { ...control, destinationKey: 'external:1', outcome: 'given' });
    else {
      // The card refund didn't go through, so the return is cancelled.
      const failed = await s.owner.mutation(api.pos.commands.returnItems.recordPayout, { ...control, destinationKey: 'external:1', outcome: 'failed' });
      await s.owner.mutation(api.pos.commands.returnItems.cancel, { ...control, operatorRevision: failed.operatorRevision });
    }
    const after = (await s.t.run(ctx => ctx.db.get(primary)))!;
    expect(after.pendingReturnId).toBeUndefined();
    expect((await s.t.run(ctx => ctx.db.get(funding)))!.paidBalance).toBe(0);
    return { s, mia, after };
  }

  it('lets a held primary take credit restored to a sixth account, and spend it once its top-up refund is paid out', async () => {
    const { s, mia, after } = await heldPrimaryTakesRestoredCredit('payout');
    expect(after.paidBalance).toBe(30000);
    expect(await s.payerCredit(await s.order(mia, 10000))).toMatchObject({ available: 30000 });
  });

  it('keeps credit a held primary took when its top-up refund is cancelled, restoring only what the refund held', async () => {
    const { s, mia, after } = await heldPrimaryTakesRestoredCredit('cancel');
    expect(after.paidBalance).toBe(80000);
    expect(await s.payerCredit(await s.order(mia, 10000))).toMatchObject({ available: 80000 });
  });

  it('quotes adjusted credit apart, so a screen knows when credit takes a paid tender row', async () => {
    const s = await setup();
    const mia = await s.create('Mia');
    await s.t.run(ctx => s.account(ctx, mia, { paidBalance: 10000, goodwillBalance: 5000, faceValue: 10000 }));
    expect(await s.payerCredit(await s.order(mia, 20000))).toMatchObject({ available: 15000, goodwill: 5000, branchId: s.branchId });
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
