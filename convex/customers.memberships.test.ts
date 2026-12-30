// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it, vi } from 'vitest';
import { insertFixture } from './testing/completeFixture.test-support';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { resolveCommerceSettings } from './commerce/model';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { addDays } from './shared/dates';
import { resortTodayIso } from './shared/time';

const modules = import.meta.glob('./**/*.ts');
const start = api.pos.commands.startPaymentAttempt.startPaymentAttempt;
const arm = api.pos.commands.armPaymentLeg.armPaymentLeg;
const record = api.pos.commands.recordPaymentLeg.recordPaymentLeg;
const settle = api.pos.commands.settleOrder.settlePaymentAttempt;
const DEVICE = 'test-payment-device-member';
const TAB = 'test-payment-tab-member-aa';
const GOLD = { name: 'Gold', price: 300000, durationMonths: 12, discountPercent: 1000, categories: ['services' as const, 'extras' as const] };

/** Checkout with one acknowledged till and the `memberships` switch as given. */
async function setup(switchTo: 'off' | 'managers' | 'everyone' = 'everyone') {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner', name: 'Desk Owner' });
  const branchId = await t.run(ctx => seedTestBranch(ctx));
  await t.run(ctx => ctx.db.insert('commerceSettings', {
    key: 'default', ...resolveCommerceSettings(null),
    saleSwitches: { products: 'off', vouchers: 'off', sessionPackages: 'off', mixedPackages: 'off', ...(switchTo === 'off' ? {} : { memberships: switchTo }) },
  }));
  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey: DEVICE });
  const load = { tillId, deviceKey: DEVICE };
  const create = (name: string) => owner.mutation(api.pos.customers.createCustomer, { name });
  let keys = 0;
  const order = async (customerId: Id<'customers'> | undefined, price: number) =>
    (await owner.mutation(api.pos.commands.addItem.addItem, { ...(customerId ? { customerId } : {}), item: { kind: 'extra', name: 'Spa oil', price } })).orderId;
  const view = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const startPay = async (orderId: Id<'orders'>) => {
    const { order: current, totals } = await view(orderId);
    return await owner.mutation(start, {
      orderId, tillId, tabKey: TAB, load, clientKey: `member-attempt-${++keys}`, expectedRevision: current.revision, expectedDue: totals.due,
      businessDate: resortTodayIso(), customers: current.customerId ? [{ customerId: current.customerId, revision: (await t.run(ctx => ctx.db.get(current.customerId!)))!.revision ?? 0 }] : [],
      vouchers: [], legs: totals.due > 0 ? [{ key: `card-${keys}`, method: 'card' as const, amount: totals.due }] : [],
    });
  };
  const pay = async (orderId: Id<'orders'>) => {
    const started = await startPay(orderId);
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey: TAB };
    for (const leg of started.attempt.legs) {
      await owner.mutation(arm, { ...attempt, load, legKey: leg.key });
      await owner.mutation(record, { ...attempt, legKey: leg.key, outcome: 'taken' });
    }
    return await owner.mutation(settle, attempt);
  };
  const plan = (terms = GOLD) => owner.mutation(api.pos.memberships.createPlan, terms);
  const sell = (orderId: Id<'orders'>, planId: Id<'membershipPlans'>) => owner.mutation(api.pos.memberships.addMembershipSale, { orderId, planId });
  const memberships = (customerId: Id<'customers'>) => t.run(ctx => ctx.db.query('customerMemberships')
    .withIndex('by_customerId_and_endsOn', q => q.eq('customerId', customerId)).collect());
  /** Sells Gold to the customer on its own bill and pays it. */
  const join = async (customerId: Id<'customers'>, planId: Id<'membershipPlans'>) => {
    const { orderId } = await owner.mutation(api.pos.memberships.addMembershipSale, { customerId, planId });
    expect(await pay(orderId)).toMatchObject({ status: 'settled' });
    return orderId;
  };
  return { t, owner, branchId, tillId, load, create, order, view, startPay, pay, plan, sell, memberships, join };
}

describe('paid memberships, switch off', () => {
  it('lets the owner set up plans but changes nothing at Checkout', async () => {
    const s = await setup('off');
    const planId = await s.plan();
    expect(await s.owner.query(api.pos.memberships.listPlans, {})).toMatchObject({
      canEdit: true, plans: [{ _id: planId, name: 'Gold', benefit: '10% off services and extras', archived: false }],
    });
    const mia = await s.create('Mia');
    const orderId = await s.order(mia, 100000);
    expect(await s.owner.query(api.pos.memberships.orderMembership, { orderId })).toBeNull();
    await expect(s.sell(orderId, planId)).rejects.toThrow('Memberships are switched off');
    expect((await s.view(orderId)).totals).toMatchObject({ due: 100000 });
  });
});

describe('paid memberships, switch on', () => {
  it.each([[[], 100005, 90004], [[{ name: 'Hot stones', minutes: 15, price: 30025 }], 130030, 117026]])('asks a member on the Money tab what Checkout asks once the bill is theirs, add-ons and all: %j', async (sold, charge, owed) => {
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    const s = await setup();
    const customerId = await s.create('Member');
    await s.join(customerId, await s.plan());
    const appointmentId = await s.t.run(async ctx => {
      const staffId = await ctx.db.insert('staff', { name: 'Example Therapist', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
      const serviceId = await ctx.db.insert('services', { slug: 'thai', name: 'Thai Massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 0, price: 100005, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
      const at = Date.now() - 3_600_000;
      const addOnId = await ctx.db.insert('serviceAddOns', { name: 'Hot stones', price: 30025, currency: 'THB', durationMin: 15, categories: [], serviceIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
      return await insertFixture(ctx, 'appointments', { addOns: sold.map(addOn => ({ addOnId, ...addOn })), serviceId, staffId, start: at, end: at + 3_600_000, blockedUntil: at + 3_600_000, guestName: 'Member', guestPhone: '0800000000', attendeeId: customerId,
        price: 100005, currency: 'THB', status: 'completed', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'MEMBER', accessToken: 'member', createdAt: 1 });
    });
    const toPay = () => s.owner.query(api.pos.customerMoney.unpaid, { customerId, today: resortTodayIso() });
    const [item] = (await toPay()).items;
    expect(item).toMatchObject({ member: true, charge, owed });
    const { orderId } = await s.owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId, customerId });
    expect((await s.view(orderId)).totals.due).toBe(item.owed);
    expect(await toPay()).toMatchObject({ items: [], bills: [{ _id: orderId, due: item.owed }] });
    vi.unstubAllEnvs();
  });

  it('quotes a member\'s bill of nobody\'s at the member price, and paying it from the tab leaves what the calendar leaves', async () => {
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const paid = async (how: 'tab' | 'calendar') => {
      const s = await setup();
      const customerId = await s.create('Member');
      await s.join(customerId, await s.plan());
      const appointmentId = await s.t.run(async ctx => {
        const staffId = await ctx.db.insert('staff', { name: 'Example Therapist', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
        const serviceId = await ctx.db.insert('services', { slug: 'thai', name: 'Thai Massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 0, price: 100005, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
        const at = Date.now() - 3_600_000;
        return await insertFixture(ctx, 'appointments', { serviceId, staffId, start: at, end: at + 3_600_000, blockedUntil: at + 3_600_000, guestName: 'Member', guestPhone: '0800000000', attendeeId: customerId,
          price: 100005, currency: 'THB', status: 'completed', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'MEMBER', accessToken: 'member', createdAt: 1 });
      });
      // As the calendar opens it: at the list price, nobody on it.
      const { orderId } = await s.owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId });
      expect((await s.view(orderId)).totals.due).toBe(100005);
      const toPay = await s.owner.query(api.pos.customerMoney.unpaid, { customerId, today: resortTodayIso() });
      expect(toPay).toMatchObject({ otherBills: [{ _id: orderId, due: 90004 }], totals: [{ currency: 'THB', amount: 90004 }] });
      if (how === 'tab') await s.owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { orderId, customerId });
      else await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
      expect((await s.view(orderId)).totals.due).toBe(90004);
      expect(await s.pay(orderId)).toMatchObject({ status: 'settled' });
      const tables = await s.t.run(async ctx => {
        const out: Record<string, unknown[]> = {};
        for (const table of Object.keys(schema.tables).sort()) out[table] = await ctx.db.query(table as 'orders').collect();
        return out;
      });
      // Codes and hashes are random; creation times count up inside one database.
      return JSON.stringify(tables, (key, value: unknown) => key === '_creationTime' ? undefined : value)
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, 'uuid').replace(/\b[0-9a-f]{64}\b/g, 'hash');
    };
    const [tab, calendar] = [await paid('tab'), await paid('calendar')];
    expect(JSON.parse(tab)).toEqual(JSON.parse(calendar));
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('approves the exact member-priced extra including rounding on a stacked row and refuses a changed quote', async () => {
    const s = await setup();
    const customerId = await s.create('Member');
    await s.join(customerId, await s.plan());
    const cashier = s.t.withIdentity({ email: 'cashier@example.com', emailVerified: true, tokenIdentifier: 'cashier' });
    await s.owner.mutation(api.auth.staffAccess.setGrant, { email: 'cashier@example.com', role: 'cashier', branchIds: [s.branchId], expectedGrant: null });
    await cashier.mutation(api.auth.staffAccess.claimInvite, {});
    const orderId = await s.order(customerId, 15);
    const request = (name: string) => cashier.mutation(api.pos.staffApprovals.create, { orderId, reason: 'Guest extra',
      payload: { kind: 'customPrice', action: 'addCustomItem', name, price: 15 } });
    const stacked = await request('Spa oil');
    expect(stacked).toMatchObject({ totalBefore: 13, totalAfter: 27 });
    expect(await s.owner.mutation(api.pos.staffApprovals.approve, { requestId: stacked.requestId })).toMatchObject({ status: 'applied' });
    expect((await s.view(orderId)).totals.total).toBe(stacked.totalAfter);
    const fresh = await request('Different extra');
    expect(fresh.totalAfter).toBe(40);
    await s.t.run(async ctx => {
      const settings = (await ctx.db.query('commerceSettings').first())!;
      await ctx.db.patch(settings._id, { saleSwitches: { ...settings.saleSwitches, memberships: 'off' } });
    });
    expect(await s.owner.mutation(api.pos.staffApprovals.approve, { requestId: fresh.requestId })).toMatchObject({ status: 'stale' });
    const unchanged = await s.view(orderId);
    expect(unchanged.lines).toHaveLength(1);
    expect(unchanged.totals.total).toBe(stacked.totalAfter);
  });

  it('sells a plan at Checkout, prices eligible rows while active, keeps paid receipts and ordinary sales as they were', async () => {
    const s = await setup();
    const planId = await s.plan();
    const mia = await s.create('Mia');
    const bob = await s.create('Bob');

    // The sale: Gold beside a ฿1,000 oil on Mia's bill. No member price on the bill that sells it.
    const first = await s.order(mia, 100000);
    expect(await s.owner.query(api.pos.memberships.orderMembership, { orderId: first })).toMatchObject({ plans: [{ _id: planId }], memberships: [], stale: false });
    await s.sell(first, planId);
    await expect(s.sell(first, planId)).rejects.toThrow('Sell one membership per bill.');
    const sale = await s.view(first);
    expect(sale.totals).toMatchObject({ due: 400000 });
    const saleRow = sale.lines.find(line => line.membershipPlanId)!;
    // The sale row is fixed: no discount or quantity.
    await expect(s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: saleRow._id, discount: { type: 'percent', value: 1000 } }))
      .rejects.toThrow('A membership is sold at its plan price');
    expect(await s.pay(first)).toMatchObject({ status: 'settled' });
    const today = resortTodayIso();
    const [membership] = await s.memberships(mia);
    expect(membership).toMatchObject({ planId, name: 'Gold', discountPercent: 1000, startsOn: today, orderId: first, lineId: saleRow._id });
    expect(membership.endsOn > addDays(today, 360)).toBe(true);

    // One active membership: no second sale while it runs.
    const again = await s.order(mia, 10000);
    expect(await s.owner.query(api.pos.memberships.orderMembership, { orderId: again })).toMatchObject({ plans: [], memberships: [{ name: 'Gold' }] });
    await expect(s.sell(again, planId)).rejects.toThrow('already a member');

    // Member price: 10% off the ฿100 oil on Mia's next bill, after a staff discount of ฿10.
    const oil = (await s.view(again)).lines[0];
    expect(oil.memberDiscount).toMatchObject({ percent: 1000 });
    await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: oil._id, discount: { type: 'amount', value: 1000 } });
    expect((await s.view(again)).totals).toMatchObject({ subtotal: 10000, member: 900, discount: 1900, due: 8100 });
    expect(await s.pay(again)).toMatchObject({ status: 'settled' });

    // Bob isn't a member: his bill is as before.
    const plain = await s.order(bob, 10000);
    expect((await s.view(plain)).lines[0].memberDiscount).toBeUndefined();
    expect((await s.view(plain)).totals).toEqual(expect.objectContaining({ due: 10000 }));

    // Once it expires the benefit ends; the paid receipt keeps its member price.
    await s.t.run(ctx => ctx.db.patch(membership._id, { endsOn: addDays(today, -1) }));
    expect((await s.view(again)).totals).toMatchObject({ member: 900, total: 8100 });
    const later = await s.order(mia, 10000);
    expect((await s.view(later)).totals).toMatchObject({ due: 10000 });
    expect(await s.owner.query(api.pos.memberships.customerMembership, { customerId: mia })).toMatchObject({
      active: [], history: [{ name: 'Gold', state: 'expired' }],
    });
  });

  it('shows both still-active plans on the kept profile after a merge', async () => {
    const s = await setup();
    const a = await s.create('Mia');
    const b = await s.create('Mia duplicate');
    await s.join(a, await s.plan());
    await s.join(b, await s.plan({ ...GOLD, name: 'Spa' }));
    await s.owner.mutation(api.pos.customers.mergeCustomers, {
      sourceId: b, destinationId: a, sourceRevision: 0, destinationRevision: 0,
      reason: 'Same guest', idempotencyKey: 'merge-two-member-plans',
    });
    const profile = await s.owner.query(api.pos.memberships.customerMembership, { customerId: a });
    expect(profile.active.map(plan => plan.name).sort()).toEqual(['Gold', 'Spa']);
    const bill = await s.order(a, 10000);
    const panel = await s.owner.query(api.pos.memberships.orderMembership, { orderId: bill });
    expect(panel?.memberships.map(plan => plan.name).sort()).toEqual(['Gold', 'Spa']);
  });

  it('refuses payment on member prices that changed since, until they are updated', async () => {
    const s = await setup();
    const planId = await s.plan();
    const mia = await s.create('Mia');
    // An open bill priced before Mia joined.
    const open = await s.order(mia, 10000);
    await s.join(mia, planId);
    expect(await s.owner.query(api.pos.memberships.orderMembership, { orderId: open })).toMatchObject({ stale: true });
    expect(await s.startPay(open)).toMatchObject({ status: "refused", code: "membership_changed" });
    expect(await s.owner.query(api.pos.customerHistory.customerUnpaid, { customerId: mia, today: resortTodayIso() }))
      .toMatchObject({ counted: 0, reviewRows: 1, total: 0 });
    await s.owner.mutation(api.pos.memberships.refreshMemberPrices, { orderId: open });
    expect(await s.owner.query(api.pos.memberships.orderMembership, { orderId: open })).toMatchObject({ stale: false });
    expect((await s.view(open)).totals).toMatchObject({ due: 9000, member: 1000 });

    // Switching memberships off leaves the priced bill stale: it is repriced without them.
    await s.t.run(async ctx => {
      const row = (await ctx.db.query('commerceSettings').first())!;
      await ctx.db.patch(row._id, { saleSwitches: { ...row.saleSwitches, memberships: 'off' } });
    });
    expect(await s.owner.query(api.pos.memberships.orderMembership, { orderId: open })).toMatchObject({ stale: true });
    expect(await s.startPay(open)).toMatchObject({ status: "refused", code: "membership_changed" });
    await s.owner.mutation(api.pos.memberships.refreshMemberPrices, { orderId: open });
    expect((await s.view(open)).totals).toMatchObject({ due: 10000 });
    expect(await s.pay(open)).toMatchObject({ status: 'settled' });
  });

  it('lets the owning payment tab update stale member prices after Swap and recover the correct balance', async () => {
    const s = await setup();
    const guest = await s.create('Mia');
    await s.join(guest, await s.plan());
    const orderId = await s.order(guest, 10000);
    const started = await s.startPay(orderId);
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    expect(started.attempt.legs[0].amount).toBe(9000);
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId: s.tillId, tabKey: TAB };
    const legKey = started.attempt.legs[0].key;
    await s.owner.mutation(arm, { ...attempt, load: s.load, legKey });
    await s.owner.mutation(record, { ...attempt, legKey, outcome: 'taken' });
    const [member] = await s.memberships(guest);
    await s.t.run(ctx => ctx.db.patch(member._id, { endsOn: addDays(resortTodayIso(), -1) }));
    expect(await s.owner.mutation(settle, attempt)).toMatchObject({ status: 'refused', code: 'membership_changed' });

    const refresh = api.pos.memberships.refreshMemberPrices;
    const swapOwner = { tillId: s.tillId, tabKey: TAB };
    await expect(s.owner.mutation(refresh, { orderId, swapOwner })).rejects.toThrow('payment_in_progress');
    const expectedRevision = (await s.view(orderId)).order.revision;
    const preview = (revision: number) => s.owner.mutation(api.pos.commands.recoverPaymentAttempt.previewPaymentRecovery, {
      ...attempt, expectedRevision: revision, customers: [{ customerId: guest, revision: 0 }], vouchers: [],
    });
    expect(await preview(expectedRevision)).toMatchObject({ next: 'swap_or_give_back', refusal: { code: 'membership_changed' } });
    expect(await s.owner.mutation(api.pos.commands.recoverPaymentAttempt.beginPaymentSwap, {
      ...attempt, expectedRevision,
    })).toMatchObject({ status: 'swap' });
    await expect(s.owner.mutation(refresh, { orderId })).rejects.toThrow('payment_in_progress');
    await expect(s.owner.mutation(refresh, { orderId, swapOwner: { ...swapOwner, tabKey: 'another-tab-member-test' } }))
      .rejects.toThrow('payment_in_progress');
    await s.owner.mutation(refresh, { orderId, swapOwner });
    const updated = await s.view(orderId);
    expect(updated.totals).toMatchObject({ due: 10000 });
    expect(await preview(updated.order.revision)).toMatchObject({ next: 'collect', balance: 1000, kept: [{ method: 'card', amount: 9000 }] });
  });

  it('keeps the membership and receipt with the same guest when correcting a paid sale', async () => {
    const s = await setup();
    const original = await s.create('Original payer');
    const replacement = await s.create('Replacement payer');
    const orderId = await s.join(original, await s.plan());
    const amend = api.pos.commands.amendOrderPayment.amendOrderPayment;
    const base = { orderId, reason: 'Correct payment record', expectedCorrectionRevision: 0 };
    for (const customerId of [replacement, null]) {
      await expect(s.owner.mutation(amend, {
        ...base, customer: { customerId, ...(customerId ? { expectedCustomerRevision: 0 } : {}) },
        idempotencyKey: 'correct-membership-guest',
      })).rejects.toThrow('refund the membership');
    }
    expect((await s.view(orderId)).order.customerId).toBe(original);
    expect(await s.memberships(original)).toHaveLength(1);
    expect(await s.memberships(replacement)).toHaveLength(0);
    await expect(s.owner.mutation(amend, {
      ...base, tenders: [{ method: 'cash', amount: GOLD.price }], idempotencyKey: 'correct-membership-tender',
    })).resolves.toMatchObject({ sequence: 1 });
  });

  it('ends the benefit when the sale is voided, and follows a merge to the kept customer', async () => {
    const s = await setup();
    const planId = await s.plan();
    const mia = await s.create('Mia');
    const saleOrder = await s.join(mia, planId);
    await s.owner.mutation(api.pos.commands.voidOrder.voidOrder, { orderId: saleOrder, reason: 'Sold by mistake' });
    const after = await s.order(mia, 10000);
    expect((await s.view(after)).totals).not.toHaveProperty('member');
    expect(await s.owner.query(api.pos.memberships.customerMembership, { customerId: mia })).toMatchObject({ active: [], history: [{ state: 'ended' }] });

    // A merge moves memberships to the kept customer, whose next bill gets the member price.
    const old = await s.create('Ann (old)');
    const kept = await s.create('Ann');
    await s.join(old, planId);
    await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: old, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-member' });
    expect(await s.memberships(old)).toEqual([]);
    expect(await s.memberships(kept)).toHaveLength(1);
    const keptBill = await s.order(kept, 10000);
    expect((await s.view(keptBill)).totals).toMatchObject({ due: 9000, member: 1000 });
  });

  it('prices a bill as soon as a member is linked as its payer, and unprices it when unlinked', async () => {
    const s = await setup();
    const planId = await s.plan();
    const mia = await s.create('Mia');
    await s.join(mia, planId);
    const walkIn = await s.order(undefined, 10000);
    await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: walkIn, customerId: mia });
    expect((await s.view(walkIn)).totals).toMatchObject({ due: 9000, member: 1000 });
    expect(await s.owner.query(api.pos.memberships.orderMembership, { orderId: walkIn })).toMatchObject({ stale: false });
    await s.owner.mutation(api.pos.commands.unlinkCustomer.unlinkCustomer, { orderId: walkIn });
    expect((await s.view(walkIn)).totals).toEqual(expect.objectContaining({ due: 10000 }));
    expect((await s.view(walkIn)).totals).not.toHaveProperty('member');
    expect(await s.pay(walkIn)).toMatchObject({ status: 'settled' });
  });

  it('sells a standalone plan from a prefilled payer without creating an empty order', async () => {
    const s = await setup();
    const planId = await s.plan();
    const mia = await s.create('Mia');
    expect(await s.owner.query(api.pos.memberships.orderMembership, { customerId: mia }))
      .toMatchObject({ plans: [{ _id: planId }], memberships: [] });
    expect(await s.t.run(ctx => ctx.db.query('orders').first())).toBeNull();
    await s.join(mia, planId);
    expect(await s.owner.query(api.pos.memberships.orderMembership, { customerId: mia }))
      .toMatchObject({ plans: [], memberships: [] });
  });

  it('keeps an active membership through a partial direct refund and ends it on the final refund', async () => {
    const s = await setup();
    const planId = await s.plan();
    const mia = await s.create('Mia');
    const orderId = await s.join(mia, planId);
    const [sale] = await s.memberships(mia);
    const refund = (amount: number, idempotencyKey: string) => s.owner.mutation(api.pos.commands.refundLine.refundLine, {
      orderId, lineId: sale.lineId, amount, currency: 'THB', method: 'card', reason: 'Membership refund', idempotencyKey,
    });
    await refund(GOLD.price / 2, 'member-refund-partial');
    expect((await s.view(await s.order(mia, 10000))).totals).toMatchObject({ due: 9000 });
    await refund(GOLD.price / 2, 'member-refund-final');
    expect((await s.view(await s.order(mia, 10000))).totals).toMatchObject({ due: 10000 });
    expect(await s.owner.query(api.pos.memberships.customerMembership, { customerId: mia }))
      .toMatchObject({ active: [], history: [{ state: 'ended' }] });
  });

  it('does not count a Return items payout twice when deciding whether the sale still stands', async () => {
    const s = await setup();
    const guest = await s.create('Mia');
    const orderId = await s.join(guest, await s.plan());
    const [membership] = await s.memberships(guest);
    const part = GOLD.price / 2;
    await s.t.run(async ctx => {
      const now = Date.now();
      const line = (await ctx.db.get(membership.lineId))!;
      // Return items keeps the return on the row and mirrors each payout for reporting.
      const returnId = await ctx.db.insert('orderReturns', {
        orderId, key: 'member-part-return', fingerprint: 'member-part-return', parts: [], effectsApplied: [], claims: [],
        voucherCredits: [], status: 'completed', operator: 'owner', tillId: 'desk', operatorRevision: 0,
        reason: 'Partial return', createdAt: now, completedAt: now,
      });
      await ctx.db.patch(line._id, { saleSnapshot: { ...line.saleSnapshot!, returnedAmount: part } });
      await ctx.db.insert('orderRefunds', {
        orderId, lineId: line._id, amount: part, currency: 'THB', returnId,
        reason: 'Partial return', idempotencyKey: 'member-part-return-mirror', method: 'card',
        createdBy: 'owner', createdByEmail: 'owner@example.com', createdAt: now, businessDate: resortTodayIso(),
      });
    });
    expect((await s.view(await s.order(guest, 10000))).totals).toMatchObject({ due: 9000 });
  });

  it('checks who can sell at payment and limits a cashier’s member view to accessible orders', async () => {
    const s = await setup('managers');
    const planId = await s.plan();
    const guest = await s.create('Mia');
    const { orderId, lineId } = await s.owner.mutation(api.pos.memberships.addMembershipSale, { customerId: guest, planId });
    const identity = { tokenIdentifier: 'cashier-member', email: 'cashier-member@example.com', emailVerified: true };
    const cashier = s.t.withIdentity(identity);
    await s.t.run(ctx => ctx.db.insert('staffGrants', {
      tokenIdentifier: identity.tokenIdentifier, email: identity.email, role: 'cashier', branchIds: [s.branchId],
      createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'owner@example.com',
    }));
    await expect(cashier.mutation(api.pos.staffApprovals.create, {
      orderId, reason: 'Discount request', payload: { kind: 'discount', lineId, discount: { type: 'percent', value: 2000 } },
    })).rejects.toThrow('A membership is sold at its plan price');
    await expect(cashier.mutation(api.pos.staffApprovals.create, {
      orderId, reason: 'Price request', payload: { kind: 'customPrice', action: 'overrideLinePrice', lineId, price: 1000, note: 'Guest asked' },
    })).rejects.toThrow('A membership is sold at its plan price');
    const deviceKey = 'test-device-member-cashier';
    const { tillId } = await cashier.mutation(api.commerce.tills.acknowledge, { deviceKey });
    const { order, totals } = await s.view(orderId);
    expect(await cashier.mutation(start, {
      orderId, tillId, tabKey: TAB, load: { tillId, deviceKey },
      clientKey: 'cashier-membership-sale', expectedRevision: order.revision, expectedDue: totals.due,
      businessDate: resortTodayIso(), customers: [{ customerId: guest, revision: 0 }],
      vouchers: [], legs: [{ key: 'card-cashier-member', method: 'card', amount: totals.due }],
    })).toMatchObject({ status: 'refused', code: 'sale_disabled' });
    await expect(cashier.query(api.pos.memberships.customerMembership, { customerId: guest })).rejects.toThrow('Not authorized');

    expect(await s.pay(orderId)).toMatchObject({ status: 'settled' });
    const otherBranch = await s.t.run(ctx => seedTestBranch(ctx, 'another-branch'));
    const draft = await s.order(guest, 10000);
    await s.t.run(ctx => ctx.db.patch(draft, { stockBranchId: otherBranch }));
    expect(await cashier.query(api.pos.memberships.orderMembership, { orderId: draft })).toBeNull();
    const { totals: crossBranch } = await s.view(draft);
    expect(crossBranch).toMatchObject({ due: 9000 });
  });

  it('holds payment and new sales while a kept customer’s membership records are being moved', async () => {
    const s = await setup();
    const planId = await s.plan();
    const sourceId = await s.create('Old profile');
    const destinationId = await s.create('Kept profile');
    await s.join(sourceId, planId);
    const open = await s.order(destinationId, 10000);
    const now = Date.now();
    await s.t.run(ctx => ctx.db.insert('customerMergeJobs', {
      sourceId, destinationId, reason: 'Duplicate', actor: 'owner@example.com', status: 'running',
      before: { sourceId, destinationId, source: { name: 'Old profile' }, destination: { name: 'Kept profile' } },
      movedOrders: 0, createdAt: now, updatedAt: now,
    }));
    expect(await s.owner.query(api.pos.memberships.orderMembership, { orderId: open }))
      .toMatchObject({ plans: [], merging: true });
    await expect(s.sell(open, planId)).rejects.toThrow('in-progress customer merge');
    expect(await s.startPay(open)).toMatchObject({ status: 'refused', code: 'membership_review' });
  });

  it('checks plan terms and an archived plan is not sold', async () => {
    const s = await setup();
    await expect(s.plan({ ...GOLD, discountPercent: 1050 })).rejects.toThrow('whole-number discount');
    await expect(s.plan({ ...GOLD, categories: [] })).rejects.toThrow('at least one category');
    await expect(s.plan({ ...GOLD, durationMonths: 0 })).rejects.toThrow('duration');
    const planId = await s.plan();
    await s.owner.mutation(api.pos.memberships.setPlanArchived, { planId, archived: true });
    const mia = await s.create('Mia');
    const orderId = await s.order(mia, 10000);
    expect(await s.owner.query(api.pos.memberships.orderMembership, { orderId })).toMatchObject({ plans: [] });
    await expect(s.sell(orderId, planId)).rejects.toThrow('no longer sold');
    expect((await s.owner.query(api.pos.memberships.listPlans, {})).plans[0]).toMatchObject({ name: 'Gold', archived: true });
  });
});
