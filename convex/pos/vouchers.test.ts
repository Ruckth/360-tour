// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bangkok, NOON, refusal, voucherDesk } from '../../tests/support/voucher-desk-fixture';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { commerceTermsOf, readCommerceSettings } from '../commerce/model';
import { CUSTOMER_PERMISSIONS } from '../shared/customerPermissions';
import { resortTodayIso } from '../shared/time';
import { issueReferralCredit } from './private/referralCredit';
import { writeVoucherExpiry } from './private/voucherEdits';

/** Gift vouchers from sale to last day, through the commands staff use (rules: docs/commerce/vouchers.md). */
const { addToOrder, onOrder, removeFromOrder } = api.pos.vouchers;
const { expireVouchers } = internal.pos.vouchers;
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
/** What starting a payment answers when a voucher on it can't pay that much, or its code isn't on the bill. */
const cannotPay = { status: 'refused', code: 'voucher_changed' };
const no = (code: string) => ({ status: 'refused', refusal: expect.objectContaining({ code }) });

describe('selling', () => {
  it('sells a product: the voucher holds what was paid, ends on its last day, and belongs to the guest on the bill', async () => {
    const s = await voucherDesk();
    const mia = await s.guest('Mia');
    const { templateId } = await s.manager.mutation(api.commerce.vouchers.saveProduct, { name: 'Spa gift', amount: 2_000_00, days: 30, onSale: true });
    const { orderId, lineId, voucherId, code } = await s.sell({ item: { templateId }, customerId: mia });
    expect(code).toMatch(/^GV-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(await s.voucher(voucherId)).toMatchObject({
      paidBalance: 2_000_00, goodwillBalance: 0, faceValue: 2_000_00, status: 'active', customerId: mia, branchId: s.branches.main,
      source: { kind: 'sale', orderId, lineId, templateId }, effectiveExpiresAt: bangkok('2027-01-27T00:00:00'),
    });
    expect(await s.entries(voucherId)).toMatchObject([{ kind: 'issue', before: { paid: 0, goodwill: 0 }, after: { paid: 2_000_00, goodwill: 0 } }]);
  });

  it('gives a chosen guest the voucher, and nobody when staff only write a name', async () => {
    const s = await voucherDesk();
    const mia = await s.guest('Mia'), noi = await s.guest('Noi');
    const chosen = await s.sell({ customerId: mia, forWhom: { customerId: noi } });
    expect((await s.voucher(chosen.voucherId)).customerId).toBe(noi);
    const named = await s.voucher((await s.sell({ customerId: mia, forWhom: { name: ' Aunt Dao ' } })).voucherId);
    expect([named.customerId, named.name]).toEqual([undefined, 'Aunt Dao']);
  });

  it('lets someone who opens only today\'s guests sell for nobody else', async () => {
    const s = await voucherDesk();
    const mia = await s.guest('Mia');
    await s.t.run(async ctx => {
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'cashier@example.com')).unique())!;
      await ctx.db.patch(grant._id, { customerAccess: CUSTOMER_PERMISSIONS.filter(key => key !== 'openAll') });
    });
    for (const about of [{ customerId: mia }, { forWhom: { customerId: mia } }]) {
      await expect(s.cashier.mutation(addToOrder, { item: { amount: 500_00 }, ...about })).rejects.toThrow("This customer isn't open to you");
    }
    await s.cashier.mutation(addToOrder, { item: { amount: 500_00 }, forWhom: { name: 'Mia' } });
  });

  it('refuses a wrong amount, a code as a name, a second price and a second piece', async () => {
    const s = await voucherDesk();
    for (const amount of [99_00, 20_001_00, 100_50, -100_00]) {
      await expect(s.owner.mutation(addToOrder, { item: { amount } })).rejects.toMatchObject(refusal('VOUCHER_AMOUNT'));
    }
    await expect(s.owner.mutation(addToOrder, { item: { amount: 500_00 }, forWhom: { name: 'GV-ABCD-2345' } })).rejects.toMatchObject(refusal('VOUCHER_NAME'));
    const { orderId, lineId } = await s.owner.mutation(addToOrder, { item: { amount: 500_00 } });
    const fixed = /has no discount or quantity/;
    await expect(s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId, qtyChange: 1 })).rejects.toThrow(fixed);
    await expect(s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId, discount: { type: 'percent', value: 10 } })).rejects.toThrow(fixed);
    await expect(s.owner.mutation(api.pos.commands.overrideLinePrice.overrideLinePrice, { lineId, price: 1_00, note: 'Friend' })).rejects.toThrow(fixed);
    expect((await s.view(orderId)).totals.due).toBe(500_00);
  });

  it('follows the switch: off for all, or managers only', async () => {
    const s = await voucherDesk();
    await s.selling('off');
    await expect(s.owner.mutation(addToOrder, { item: { amount: 500_00 } })).rejects.toMatchObject(refusal('SALE_SWITCH_OFF'));
    await s.selling('managers');
    await expect(s.cashier.mutation(addToOrder, { item: { amount: 500_00 } })).rejects.toMatchObject(refusal('SALE_SWITCH_MANAGERS_ONLY'));
    await s.manager.mutation(addToOrder, { item: { amount: 500_00 } });
  });

  it('makes no voucher until the bill is paid, and none when selling is switched off before that', async () => {
    const s = await voucherDesk();
    const { orderId } = await s.owner.mutation(addToOrder, { item: { amount: 500_00 } });
    await s.selling('off');
    expect(await s.start(orderId)).toMatchObject({ status: 'refused', code: 'sale_disabled' });
    expect(await s.t.run(ctx => ctx.db.query('vouchers').first())).toBeNull();
  });
});

describe('paying', () => {
  it('pays part of a bill and keeps the rest on the code for the next one', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    const first = await s.bill(1_200_00);
    expect(await s.enter(first, code)).toEqual({ status: 'entered', voucherId });
    expect(await s.pay(first, [{ voucherId, paid: 400_00, goodwill: 0 }])).toMatchObject({ status: 'settled' });
    expect((await s.voucher(voucherId)).paidBalance).toBe(600_00);
    const second = await s.bill(600_00);
    await s.enter(second, code.toLowerCase().replaceAll('-', ' '));
    expect(await s.pay(second, [{ voucherId, paid: 600_00, goodwill: 0 }])).toMatchObject({ status: 'settled' });
    expect(await s.voucher(voucherId)).toMatchObject({ paidBalance: 0, status: 'active' });
    expect((await s.entries(voucherId)).map(row => [row.kind, row.after.paid])).toEqual([['issue', 1_000_00], ['spend', 600_00], ['spend', 0]]);
    expect(await s.enter(await s.bill(100_00), code)).toEqual(no('VOUCHER_USED_UP'));
  });

  it('takes two vouchers on one bill and refuses a third', async () => {
    const s = await voucherDesk();
    const [one, two, three] = [await s.sell({ item: { amount: 300_00 } }), await s.sell({ item: { amount: 500_00 } }), await s.sell()];
    const orderId = await s.bill(900_00);
    await s.enter(orderId, one.code);
    await s.enter(orderId, two.code);
    expect(await s.enter(orderId, three.code)).toEqual(no('VOUCHER_LIMIT'));
    expect((await s.onBill(orderId)).vouchers.map(row => [row.voucherId, row.paid, row.problem])).toEqual([[one.voucherId, 300_00, null], [two.voucherId, 500_00, null]]);
    await s.pay(orderId, [{ voucherId: one.voucherId, paid: 300_00, goodwill: 0 }, { voucherId: two.voucherId, paid: 500_00, goodwill: 0 }]);
    expect([(await s.voucher(one.voucherId)).paidBalance, (await s.voucher(two.voucherId)).paidBalance]).toEqual([0, 0]);
    const receipt = await s.view(orderId);
    expect(receipt.payments.map(row => row.amount)).toEqual([100_00]);
    expect(receipt.voucherPayments?.map(row => row.amount)).toEqual([300_00, 500_00]);
  });

  it('never spends more than the voucher holds', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell({ item: { amount: 300_00 } });
    const [first, second] = [await s.bill(300_00), await s.bill(300_00)];
    await s.enter(first, code);
    await s.enter(second, code);
    expect(await s.start(await s.bill(900_00), [{ voucherId, paid: 300_01, goodwill: 0 }])).toMatchObject(cannotPay);
    await s.pay(first, [{ voucherId, paid: 300_00, goodwill: 0 }]);
    expect(await s.start(second, [{ voucherId, paid: 300_00, goodwill: 0 }])).toMatchObject(cannotPay);
    expect(await s.voucher(voucherId)).toMatchObject({ paidBalance: 0, goodwillBalance: 0 });
  });

  it('shows no second card instruction for a voucher another bill is being paid with now', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell({ item: { amount: 300_00 } });
    const bills = [await s.bill(500_00), await s.bill(500_00)];
    for (const orderId of bills) await s.enter(orderId, code);
    const part = [{ voucherId, paid: 300_00, goodwill: 0 }];
    // Both payments start while the voucher is still whole.
    const [first, second] = [await s.start(bills[0], part), await s.start(bills[1], part)];
    expect(await s.arm(first)).toMatchObject({ status: 'instruct' });
    const inUse = { status: 'refused', code: 'benefit_in_use', message: expect.stringContaining('another bill') };
    expect(await s.arm(second)).toMatchObject(inUse);
    // A bill that asks for the voucher now hears it at once, also when the voucher pays all of it.
    const third = await s.bill(300_00);
    await s.enter(third, code);
    expect(await s.start(third, part)).toMatchObject(inUse);
    // Not taken on the first bill frees the voucher for the second.
    await s.record(first, 'declined');
    expect(await s.arm(second)).toMatchObject({ status: 'instruct' });
  });

  it('lets two bills share a voucher that covers both, and forgets an instruction after ten minutes', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell({ item: { amount: 600_00 } });
    const bills = [await s.bill(500_00), await s.bill(500_00), await s.bill(500_00)];
    for (const orderId of bills) await s.enter(orderId, code);
    const part = [{ voucherId, paid: 300_00, goodwill: 0 }];
    const payments = [await s.start(bills[0], part), await s.start(bills[1], part), await s.start(bills[2], part)];
    expect(await s.arm(payments[0])).toMatchObject({ status: 'instruct' });
    expect(await s.arm(payments[1])).toMatchObject({ status: 'instruct' });
    expect(await s.arm(payments[2])).toMatchObject({ status: 'refused', code: 'benefit_in_use' });
    s.at(NOON + 10 * 60_000);
    expect(await s.arm(payments[2])).toMatchObject({ status: 'instruct' });
  });

  it('does not take a voucher from under a card that is being charged', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell({ item: { amount: 300_00 } });
    const [whole, part] = [await s.bill(300_00), await s.bill(500_00)];
    for (const orderId of [whole, part]) await s.enter(orderId, code);
    const funding = [{ voucherId, paid: 300_00, goodwill: 0 }];
    const [alone, withCard] = [await s.start(whole, funding), await s.start(part, funding)];
    await s.arm(withCard);
    expect(await s.settle(alone)).toMatchObject({ status: 'refused', code: 'benefit_in_use' });
    await s.record(withCard, 'taken');
    expect(await s.settle(withCard)).toMatchObject({ status: 'settled' });
  });

  it('keeps a voucher for the guest whose card was charged until that payment ends, however long it takes', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell({ item: { amount: 300_00 } });
    const [charged, other] = [await s.bill(500_00), await s.bill(500_00)];
    for (const orderId of [charged, other]) await s.enter(orderId, code);
    const part = [{ voucherId, paid: 300_00, goodwill: 0 }];
    const [first, second] = [await s.start(charged, part), await s.start(other, part)];
    await s.arm(first);
    await s.record(first, 'taken');
    s.at(NOON + 5 * 3_600_000);
    expect(await s.arm(second)).toMatchObject({ status: 'refused', code: 'benefit_in_use' });
    // Also while its bill is being changed after the payment, the guest's card money still on it.
    const attemptId = (first as { attempt: { attemptId: Id<'paymentAttempts'> } }).attempt.attemptId;
    await s.t.run(ctx => ctx.db.patch(attemptId, { status: 'refused' }));
    expect(await s.arm(second)).toMatchObject({ status: 'refused', code: 'benefit_in_use' });
    // The card given back in full: nobody is owed the voucher any more.
    const [leg] = (await s.t.run(ctx => ctx.db.get(attemptId)))!.legs;
    await s.t.run(ctx => ctx.db.patch(attemptId, { resolution: { resolvedAt: Date.now(), giveBackLegs: [{ ...leg, key: 'back' }] } }));
    expect(await s.arm(second)).toMatchObject({ status: 'instruct' });
  });

  it('needs the code on this bill: an id seen on a receipt pays nothing', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    const orderId = await s.bill(500_00);
    const pays = [{ voucherId, paid: 500_00, goodwill: 0 }];
    expect(await s.start(orderId, pays)).toMatchObject(cannotPay);
    await s.enter(orderId, code);
    await s.owner.mutation(removeFromOrder, { orderId, voucherId });
    expect(await s.start(orderId, pays)).toMatchObject(cannotPay);
    await s.enter(orderId, code);
    expect(await s.pay(orderId, pays)).toMatchObject({ status: 'settled' });
  });

  it('greys the button with the reason on a bill that sells voucher value', async () => {
    const s = await voucherDesk();
    const { code } = await s.sell();
    const { orderId } = await s.owner.mutation(addToOrder, { item: { amount: 500_00 } });
    expect(await s.onBill(orderId)).toMatchObject({ offered: true, block: 'sellsVoucherValue' });
    expect(await s.enter(orderId, code)).toEqual({ status: 'refused', refusal: { code: 'VOUCHER_NOT_ALLOWED', reason: 'sellsVoucherValue' } });
  });

  it('works while selling is off once a code exists, and offers nothing before', async () => {
    const s = await voucherDesk();
    await s.selling('off');
    const orderId = await s.bill(500_00);
    expect((await s.onBill(orderId)).offered).toBe(false);
    await s.selling('everyone');
    const { voucherId, code } = await s.sell();
    await s.selling('off');
    expect((await s.onBill(orderId)).offered).toBe(true);
    await s.enter(orderId, code);
    expect(await s.pay(orderId, [{ voucherId, paid: 500_00, goodwill: 0 }])).toMatchObject({ status: 'settled' });
  });

  it('says which branch a voucher belongs to, and refuses it at another', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    await s.t.run(ctx => ctx.db.patch(voucherId, { branchId: s.branches.town }));
    expect(await s.enter(await s.bill(500_00), code)).toEqual({ status: 'refused', refusal: expect.objectContaining({ code: 'VOUCHER_WRONG_BRANCH', branchName: 'town' }) });
    // Someone who doesn't work there can't open it by its id either.
    expect(await s.sheet(voucherId, s.cashier)).toBeNull();
    await expect(s.slip(voucherId, s.cashier)).rejects.toMatchObject(refusal('ADJUSTMENT_TARGET_MISSING'));
    await expect(s.change(voucherId, { kind: 'rename', input: { name: 'Mine' } }, s.cashier)).rejects.toMatchObject(refusal('ADJUSTMENT_TARGET_MISSING'));
  });

  it('stops one person after ten wrong codes in a minute, a right one included, and nobody else', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    const orderId = await s.bill(500_00);
    for (let n = 0; n < 10; n++) expect(await s.enter(orderId, 'GV-AAAA-AAAA', s.cashier)).toEqual(no('VOUCHER_NOT_FOUND'));
    expect(await s.enter(orderId, code, s.cashier)).toEqual({ status: 'refused', refusal: { code: 'VOUCHER_TRIES' } });
    expect(await s.lookUp(code, s.cashier)).toEqual({ status: 'refused', refusal: { code: 'VOUCHER_TRIES' } });
    expect(await s.lookUp(code)).toEqual({ status: 'found', voucherId });
    s.at(NOON + 61_000);
    expect(await s.lookUp(code, s.cashier)).toEqual({ status: 'found', voucherId });
  });

  it.each([
    ['VOUCHER_USED_UP', s => s.t.run(ctx => ctx.db.patch(s.voucherId, { paidBalance: 0 }))],
    ['VOUCHER_WRONG_BRANCH', s => s.t.run(ctx => ctx.db.patch(s.voucherId, { branchId: s.branches.town }))],
    ['VOUCHER_REPLACED', s => s.change(s.voucherId, { kind: 'reissue', input: {} })],
    ['VOUCHER_PAUSED', s => s.change(s.voucherId, { kind: 'pause', input: {} })],
  ] satisfies Array<[string, (s: Awaited<ReturnType<typeof voucherDesk>> & { voucherId: Id<'vouchers'> }) => Promise<unknown>]>)('counts a code refused as %s as a try too', async (reason, make) => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    await make({ ...s, voucherId });
    const orderId = await s.bill(500_00);
    for (let n = 0; n < 10; n++) expect(await s.enter(orderId, code, s.cashier)).toEqual(no(reason));
    expect(await s.enter(orderId, code, s.cashier)).toEqual(no('VOUCHER_TRIES'));
  });
});

describe('the bill a code is on', () => {
  it('forgets the code when the last item goes: the next guest pays in full', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    const orderId = await s.bill(400_00);
    await s.enter(orderId, code);
    await s.owner.mutation(api.pos.commands.removeLine.removeLine, { lineId: (await s.view(orderId)).lines[0]._id });
    const { order } = await s.view(orderId);
    expect([order.enteredVouchers, order.creditBranchId]).toEqual([undefined, undefined]);
    await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Tea', price: 300_00 } });
    expect((await s.onBill(orderId)).vouchers).toEqual([]);
    expect(await s.start(orderId, [{ voucherId, paid: 300_00, goodwill: 0 }])).toMatchObject(cannotPay);
    expect(await s.pay(orderId)).toMatchObject({ status: 'settled' });
    expect((await s.voucher(voucherId)).paidBalance).toBe(1_000_00);
  });

  it('stays at the voucher\'s branch until the code comes off', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    const orderId = await s.bill(400_00);
    await s.enter(orderId, code);
    await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Tea', price: 100_00 } });
    expect((await s.view(orderId)).order.creditBranchId).toBe(s.branches.main);
    const elsewhere = () => s.owner.mutation(addToOrder, { orderId, item: { amount: 500_00 }, branchId: s.branches.town });
    await expect(elsewhere()).rejects.toMatchObject(refusal('BRANCH_CHANGED'));
    await s.owner.mutation(removeFromOrder, { orderId, voucherId });
    await elsewhere();
    expect((await s.view(orderId)).order.creditBranchId).toBe(s.branches.town);
  });

  it('says in its history who entered and took off a code, with the mask only', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    const orderId = await s.bill(400_00);
    await s.enter(orderId, code, s.cashier);
    await s.enter(orderId, code, s.cashier);
    await s.manager.mutation(removeFromOrder, { orderId, voucherId });
    const { page } = await s.owner.query(api.pos.orders.orderHistory, { orderId, paginationOpts: { numItems: 20, cursor: null } });
    const voucher = `GV-••••-${code.slice(-4)}`;
    expect(page.filter(row => row.kind.startsWith('voucher_'))).toMatchObject([
      { kind: 'voucher_taken_off', actor: 'manager@example.com', before: { voucher } }, { kind: 'voucher_entered', actor: 'cashier@example.com', after: { voucher } },
    ]);
    expect(JSON.stringify(page)).not.toContain(code);
  });
});

describe('returns and voids', () => {
  it('puts a returned item paid by voucher back on that voucher, never in cash', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    const orderId = await s.bill(400_00);
    await s.enter(orderId, code);
    await s.pay(orderId, [{ voucherId, paid: 400_00, goodwill: 0 }]);
    const [line] = (await s.view(orderId)).lines;
    const returned = await s.returnLine(orderId, line._id);
    expect(returned).toMatchObject({ status: 'completed', voucherCredits: [{ paid: 400_00, goodwill: 0 }] });
    expect(returned.destinations.map(row => row.kind)).toEqual(['voucher']);
    expect(await s.voucher(voucherId)).toMatchObject({ paidBalance: 1_000_00, status: 'active' });
    expect(await s.enter(await s.bill(100_00), code)).toEqual({ status: 'entered', voucherId });
  });

  it('gives money back only for an untouched voucher sold by mistake, and empties it', async () => {
    const s = await voucherDesk();
    const { orderId, lineId, voucherId, code } = await s.sell();
    await expect(s.returnLine(orderId, lineId)).rejects.toMatchObject(refusal('RETURN_VOUCHER_NOT_REFUNDABLE'));
    expect(await s.returnLine(orderId, lineId, true)).toMatchObject({ destinations: [{ kind: 'external', method: 'card', amount: 1_000_00 }] });
    expect(await s.enter(await s.bill(100_00), code)).toMatchObject({ status: 'refused' });
    expect((await s.voucher(voucherId)).paidBalance).toBe(0);
  });

  it('voids a sale nobody spent from and kills its code', async () => {
    const s = await voucherDesk();
    const { orderId, voucherId, code } = await s.sell();
    await s.voidBill(orderId);
    expect(await s.voucher(voucherId)).toMatchObject({ paidBalance: 0, status: 'revoked' });
    expect(await s.enter(await s.bill(500_00), code)).toMatchObject({ status: 'refused' });
  });

  it('refuses to void a sale after part of the voucher was used', async () => {
    const s = await voucherDesk();
    const { orderId, voucherId, code } = await s.sell();
    const spend = await s.bill(100_00);
    await s.enter(spend, code);
    await s.pay(spend, [{ voucherId, paid: 100_00, goodwill: 0 }]);
    await expect(s.voidBill(orderId)).rejects.toMatchObject(refusal('COMMERCE_VOID_RECONCILIATION_REQUIRED'));
    expect(await s.voucher(voucherId)).toMatchObject({ paidBalance: 900_00, status: 'active' });
  });
});

describe('the last day', () => {
  const lastSecond = bangkok('2027-12-27T23:59:59');

  it('ends the time to void the sale: what the guest lost is counted by then', async () => {
    const s = await voucherDesk();
    const { orderId, voucherId } = await s.sell();
    s.at(lastSecond + 1000);
    await s.t.mutation(expireVouchers, {});
    await expect(s.voidBill(orderId)).rejects.toMatchObject(refusal('COMMERCE_VOID_RECONCILIATION_REQUIRED'));
    expect((await s.voucher(voucherId)).status).toBe('expired');
  });

  it('pays until 23:59:59 in Bangkok and not at 00:00', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    s.at(lastSecond);
    const orderId = await s.bill(100_00);
    await s.enter(orderId, code);
    expect(await s.pay(orderId, [{ voucherId, paid: 100_00, goodwill: 0 }])).toMatchObject({ status: 'settled' });
    const late = await s.bill(100_00);
    await s.enter(late, code);
    s.at(lastSecond + 1000);
    expect(await s.start(late, [{ voucherId, paid: 100_00, goodwill: 0 }])).toMatchObject(cannotPay);
    expect((await s.onBill(late)).vouchers[0].problem).toMatchObject({ code: 'VOUCHER_EXPIRED' });
    expect(await s.enter(await s.bill(100_00), code)).toEqual(no('VOUCHER_EXPIRED'));
  });

  it('is written down at night, once, and not for a paused voucher or credit', async () => {
    const s = await voucherDesk();
    const { voucherId } = await s.sell(), paused = await s.sell();
    await s.change(paused.voucherId, { kind: 'pause', input: {} });
    s.at(lastSecond);
    await s.t.mutation(expireVouchers, {});
    expect((await s.voucher(voucherId)).status).toBe('active');
    s.at(lastSecond + 1000);
    await s.t.mutation(expireVouchers, {});
    await s.t.mutation(expireVouchers, {});
    expect(await s.voucher(voucherId)).toMatchObject({ status: 'expired', paidBalance: 0 });
    expect((await s.entries(voucherId)).filter(row => row.kind === 'expire')).toMatchObject([{ before: { paid: 1_000_00 }, after: { paid: 0 } }]);
    expect(await s.voucher(paused.voucherId)).toMatchObject({ status: 'active', paidBalance: 1_000_00 });
  });

  it.each(['before', 'after'] as const)('brings the lost value back as goodwill only, by a manager (%s the nightly run)', async when => {
    const s = await voucherDesk();
    await s.cashierMay({ benefitEdit: 'cashier' });
    const { voucherId, code } = await s.sell();
    s.at(lastSecond + 1000);
    if (when === 'after') await s.t.mutation(expireVouchers, {});
    expect(await s.sheet(voucherId)).toMatchObject({ state: 'expired', lost: 1_000_00 });
    const longer = { kind: 'extend' as const, input: { lastDay: '2028-01-31' } };
    await expect(s.change(voucherId, longer, s.cashier)).rejects.toMatchObject(refusal('NEEDS_MANAGER'));
    await s.change(voucherId, longer, s.manager);
    expect(await s.voucher(voucherId)).toMatchObject({ status: 'active', paidBalance: 0, goodwillBalance: 1_000_00, effectiveExpiresAt: bangkok('2028-02-01T00:00:00') });
    const { goodwillByDay } = await s.owner.query(api.marketing.report.getReport, { from: '2027-12-28', to: '2027-12-28', basis: 'cash' });
    expect(goodwillByDay).toEqual([{ day: '2027-12-28', target: 'voucher', reasonCode: 'guestRequest', units: 0, faceValue: 1_000_00 }]);
    // The ledger still adds up: each row starts where the last one stopped.
    const rows = await s.entries(voucherId);
    expect(rows.map(row => row.kind)).toEqual(['issue', 'expire', 'edit']);
    rows.slice(1).forEach((row, index) => expect(row.before).toEqual(rows[index].after));
    const orderId = await s.bill(300_00);
    await s.enter(orderId, code);
    expect(await s.pay(orderId, [{ voucherId, paid: 0, goodwill: 300_00 }])).toMatchObject({ status: 'settled' });
  });

  it('adds up what guests paid and never used, in the month of the last day', async () => {
    const s = await voucherDesk();
    const figures = (who = s.manager) => who.query(api.pos.vouchers.expiredUnused, {});
    const none = { paid: 0, count: 0, more: false };
    const product = async (days: number) =>
      (await s.manager.mutation(api.commerce.vouchers.saveProduct, { name: `${days} days`, amount: 1_000_00, days, onSale: true })).templateId;
    // Last days: 31 December (its end is stored as 1 January, 00:00), and 1 January.
    const december = await s.sell({ item: { templateId: await product(4) } });
    const january = await s.sell({ item: { templateId: await product(5) } });
    await s.sell({ item: { templateId: await product(4) }, branchId: s.branches.town });
    const orderId = await s.bill(300_00);
    await s.enter(orderId, december.code);
    await s.pay(orderId, [{ voucherId: december.voucherId, paid: 300_00, goodwill: 0 }]);
    await s.change(december.voucherId, { kind: 'addGoodwill', input: { amount: 50_00 } });
    expect(await figures()).toEqual({ thisMonth: none, lastMonth: none });

    // The same before and after the nightly run; a manager sees only their own branch, and only money that was paid.
    s.at(bangkok('2027-01-02T00:00:00'));
    const ended = { thisMonth: { ...none, paid: 1_000_00, count: 1 }, lastMonth: { ...none, paid: 700_00, count: 1 } };
    expect(await figures()).toEqual(ended);
    await s.t.mutation(expireVouchers, {});
    expect(await figures()).toEqual(ended);
    expect((await figures(s.owner)).lastMonth).toEqual({ ...none, paid: 1_700_00, count: 2 });

    // Brought back, the money stays where it was lost, and ending a second time adds nothing.
    for (const { voucherId } of [december, january]) await s.change(voucherId, { kind: 'extend', input: { lastDay: '2027-01-20' } });
    expect(await figures()).toEqual(ended);
    s.at(bangkok('2027-01-21T00:00:00'));
    expect(await figures()).toEqual(ended);
    await s.t.mutation(expireVouchers, {});
    expect(await figures()).toEqual(ended);
    // Written down weeks late, it still belongs to the month of its last day.
    const late = await s.sell({ item: { templateId: await product(3) } });
    s.at(bangkok('2027-02-10T00:00:00'));
    const january2 = { ...none, paid: 2_000_00, count: 2 };
    expect((await figures()).lastMonth).toEqual(january2);
    await s.t.mutation(expireVouchers, {});
    expect((await figures()).lastMonth).toEqual(january2);
    await s.change(late.voucherId, { kind: 'extend', input: { lastDay: '2027-03-31' } });
    expect((await figures()).lastMonth).toEqual(january2);
    await expect(figures(s.cashier)).rejects.toThrow();
  });

  it('fills a branch\'s figure from that branch only, however many others ended', async () => {
    const s = await voucherDesk();
    const { voucherId } = await s.sell();
    await s.t.run(async ctx => {
      const { faceValue, paidBalance, goodwillBalance, issuedExpiresAt, status, source, revision, settingsRevision, terms } = (await ctx.db.get(voucherId))!;
      const soon = { faceValue, paidBalance, goodwillBalance, issuedExpiresAt, status, source, revision, settingsRevision, terms, effectiveExpiresAt: bangkok('2026-12-29T00:00:00') };
      for (let n = 0; n < 301; n++) await ctx.db.insert('vouchers', { ...soon, branchId: s.branches.town });
      await ctx.db.patch(voucherId, { effectiveExpiresAt: bangkok('2026-12-30T00:00:00') });
    });
    s.at(bangkok('2026-12-31T00:00:00'));
    const mine = { paid: 1_000_00, count: 1, more: false };
    for (const night of [false, true]) {
      if (night) await s.t.run(async ctx => {
        for (const row of await ctx.db.query('vouchers').collect()) await writeVoucherExpiry(ctx, row, Date.now());
      });
      expect((await s.manager.query(api.pos.vouchers.expiredUnused, {})).thisMonth).toEqual(mine);
      expect((await s.owner.query(api.pos.vouchers.expiredUnused, {})).thisMonth).toMatchObject({ count: 300, more: true });
    }
  });

  it('waits at night for an open return, and ends once that is settled', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    const orderId = await s.bill(500_00);
    await s.enter(orderId, code);
    await s.pay(orderId, [{ voucherId, paid: 300_00, goodwill: 0 }]);
    s.at(lastSecond);
    // The card's part is still to be given back, so the return holds the voucher.
    await s.returnLine(orderId, (await s.view(orderId)).lines[0]._id);
    s.at(lastSecond + 1000);
    await s.t.mutation(expireVouchers, {});
    expect(await s.voucher(voucherId)).toMatchObject({ status: 'active', paidBalance: 700_00, pendingReturnId: expect.any(String) });
  });

  it('leaves a package voucher its paid value for the package\'s refund', async () => {
    const s = await voucherDesk();
    const { orderId, lineId, voucherId } = await s.sell();
    await s.change(voucherId, { kind: 'addGoodwill', input: { amount: 50_00 } });
    await s.t.run(async ctx => {
      const packageId = await ctx.db.insert('packages', { name: 'Spa day', status: 'active', sort: 0, revision: 0 });
      const packageVersionId = await ctx.db.insert('packageVersions', {
        packageId, version: 1, name: 'Spa day', price: 1_000_00, validityDays: 365, allowTransfer: true, contents: [], estimatedSplit: [],
      });
      await ctx.db.patch(voucherId, { source: { kind: 'package', orderId, lineId, contentKey: 'gift', packageVersionId } });
    });
    s.at(lastSecond + 1000);
    await s.t.mutation(expireVouchers, {});
    expect(await s.voucher(voucherId)).toMatchObject({ status: 'expired', paidBalance: 1_000_00, goodwillBalance: 0 });
    expect((await s.manager.query(api.pos.vouchers.expiredUnused, {})).thisMonth).toEqual({ paid: 0, count: 0, more: false });
  });

  it('counts days paused only from a last day set during the pause', async () => {
    const s = await voucherDesk();
    const { voucherId } = await s.sell();
    await s.change(voucherId, { kind: 'pause', input: {} });
    s.at(NOON + 10 * 86_400_000);
    await s.change(voucherId, { kind: 'shorten', input: { lastDay: '2027-01-31', consent: 'Agreed at the desk' } });
    const history = (who: typeof s.owner) => who.query(api.commerce.history.staffPage, { target: { targetType: 'voucher', targetId: voucherId }, paginationOpts: { numItems: 20, cursor: null } });
    expect((await history(s.manager)).page[0].staff).toMatchObject({ agreed: 'Agreed at the desk' });
    expect((await history(s.cashier)).page[0]).not.toHaveProperty('staff.agreed');
    await s.change(voucherId, { kind: 'resume', input: {} });
    expect((await s.voucher(voucherId)).effectiveExpiresAt).toBe(bangkok('2027-02-01T00:00:00'));
    await s.change(voucherId, { kind: 'pause', input: {} });
    s.at(NOON + 13 * 86_400_000);
    await s.change(voucherId, { kind: 'extend', input: { lastDay: '2027-02-10' } });
    s.at(NOON + 15 * 86_400_000);
    await s.change(voucherId, { kind: 'resume', input: {} });
    expect((await s.voucher(voucherId)).effectiveExpiresAt).toBe(bangkok('2027-02-13T00:00:00'));
  });

  it('compares a new last day with the one Resume would give today, so Extend never takes a day away', async () => {
    const s = await voucherDesk();
    // Ends 27 January 2027; paused for 40 days, Resume would make it 8 March.
    const mia = await s.guest('Mia');
    const { templateId } = await s.manager.mutation(api.commerce.vouchers.saveProduct, { name: 'Spa gift', amount: 1_000_00, days: 31, onSale: true });
    const { voucherId } = await s.sell({ item: { templateId }, customerId: mia });
    await s.change(voucherId, { kind: 'pause', input: {} });
    s.at(NOON + 40 * 86_400_000);
    const state = async () => (await s.owner.query(api.pos.customerHistory.customerBalances, { customerId: mia, today: resortTodayIso(Date.now()) }))!.items[0];
    expect(await state()).toMatchObject({ state: 'paused', balance: 1_000_00, expiresAt: bangkok('2027-03-09T00:00:00') });
    for (const lastDay of ['2027-02-20', '2027-03-08']) {
      await expect(s.change(voucherId, { kind: 'extend', input: { lastDay } }, s.manager)).rejects.toMatchObject(refusal('ADJUSTMENT_INVALID_INPUT'));
    }
    await expect(s.change(voucherId, { kind: 'shorten', input: { lastDay: '2027-03-08', consent: 'Agreed' } })).rejects.toMatchObject(refusal('ADJUSTMENT_INVALID_INPUT'));
    // The days up to today are in the new day already; only those from now on are added.
    await s.change(voucherId, { kind: 'extend', input: { lastDay: '2027-03-09' } }, s.manager);
    expect(await state()).toMatchObject({ state: 'paused', expiresAt: bangkok('2027-03-10T00:00:00') });
    s.at(NOON + 42 * 86_400_000);
    await s.change(voucherId, { kind: 'shorten', input: { lastDay: '2027-03-10', consent: 'Agreed' } });
    await s.change(voucherId, { kind: 'resume', input: {} });
    expect((await s.voucher(voucherId)).effectiveExpiresAt).toBe(bangkok('2027-03-11T00:00:00'));
  });

  it('moves later by the days a voucher was paused', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    await s.change(voucherId, { kind: 'pause', input: {} });
    expect(await s.enter(await s.bill(100_00), code)).toEqual(no('VOUCHER_PAUSED'));
    // Whole days, whatever the hour: the end stays at midnight.
    s.at(NOON + 10 * 86_400_000 + 5 * 3_600_000);
    await s.change(voucherId, { kind: 'resume', input: {} });
    expect((await s.voucher(voucherId)).effectiveExpiresAt).toBe(bangkok('2028-01-07T00:00:00'));
  });
});

describe('a new code', () => {
  it('kills the old one, also where it was already entered', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    const open = await s.bill(500_00);
    await s.enter(open, code);
    await s.change(voucherId, { kind: 'reissue', input: {} }, s.manager);
    const next = await s.codeOf(voucherId);
    expect(next).not.toBe(code);
    const pays = [{ voucherId, paid: 500_00, goodwill: 0 }];
    expect((await s.onBill(open)).vouchers[0].problem).toMatchObject({ code: 'VOUCHER_REPLACED' });
    expect(await s.start(open, pays)).toMatchObject(cannotPay);
    expect(await s.enter(open, code)).toEqual(no('VOUCHER_REPLACED'));
    expect(await s.enter(open, next)).toEqual({ status: 'entered', voucherId });
    expect(await s.pay(open, pays)).toMatchObject({ status: 'settled' });
  });

  it('brings back a stopped voucher with its value', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    await s.change(voucherId, { kind: 'disable', input: {} }, s.manager);
    expect(await s.enter(await s.bill(100_00), code)).toEqual(no('VOUCHER_DISABLED'));
    expect(await s.voucher(voucherId)).toMatchObject({ status: 'disabled', paidBalance: 1_000_00 });
    await s.change(voucherId, { kind: 'reissue', input: {} }, s.manager);
    expect(await s.enter(await s.bill(100_00), await s.codeOf(voucherId))).toEqual({ status: 'entered', voucherId });
  });
});

it('wants a later last day before a new code, for a voucher stopped before its end', async () => {
  const s = await voucherDesk();
  const { voucherId, code } = await s.sell();
  await s.change(voucherId, { kind: 'disable', input: {} });
  s.at(bangkok('2028-01-10T12:00:00'));
  await expect(s.change(voucherId, { kind: 'reissue', input: {} })).rejects.toMatchObject({ data: { code: 'ADJUSTMENT_ENDED', message: expect.stringContaining('Extend it first') } });
  const longer = { kind: 'extend' as const, input: { lastDay: '2028-03-31' } };
  expect((await s.sheet(voucherId))!.edits.map(edit => edit.kind)).toContain('extend');
  expect((await s.sheet(voucherId, s.cashier))!.edits.map(edit => edit.kind)).not.toContain('extend');
  await expect(s.change(voucherId, longer, s.cashier)).rejects.toMatchObject(refusal('NEEDS_MANAGER'));
  await s.change(voucherId, longer);
  // Still stopped: only a new code opens it.
  expect(await s.enter(await s.bill(100_00), code)).toEqual(no('VOUCHER_DISABLED'));
  await s.change(voucherId, { kind: 'reissue', input: {} });
  expect(await s.enter(await s.bill(100_00), await s.codeOf(voucherId))).toEqual({ status: 'entered', voucherId });
});

describe('who may change a voucher', () => {
  it('refuses a cashier who calls each manager command directly, and changes nothing', async () => {
    const s = await voucherDesk();
    await s.cashierMay({ benefitEdit: 'cashier' });
    const { voucherId } = await s.sell();
    const before = await s.voucher(voucherId);
    const edits: Array<Parameters<typeof s.change>[1]> = [
      { kind: 'removeGoodwill', input: { amount: 1_00 } }, { kind: 'reissue', input: {} }, { kind: 'disable', input: {} },
      { kind: 'shorten', input: { lastDay: '2027-01-31', consent: 'Agreed' } },
    ];
    for (const edit of edits) await expect(s.change(voucherId, edit, s.cashier), edit.kind).rejects.toMatchObject(refusal('ADJUSTMENT_FORBIDDEN'));
    expect(await s.voucher(voucherId)).toEqual(before);
    // Free value is asked for, even when cashiers may change dates.
    expect(await s.change(voucherId, { kind: 'addGoodwill', input: { amount: 100_00 } }, s.cashier)).toMatchObject({ status: 'approvalRequired' });
    expect(await s.voucher(voucherId)).toEqual(before);
    // What they may do alone.
    await s.change(voucherId, { kind: 'rename', input: { name: 'Aunt Dao' } }, s.cashier);
    await s.change(voucherId, { kind: 'extend', input: { lastDay: '2028-01-31' } }, s.cashier);
    expect(await s.voucher(voucherId)).toMatchObject({ name: 'Aunt Dao', effectiveExpiresAt: bangkok('2028-02-01T00:00:00') });
  });

  it('lets only the owner make the end earlier, and only with what the guest agreed', async () => {
    const s = await voucherDesk();
    const { voucherId } = await s.sell();
    const earlier = (consent?: string) => ({ kind: 'shorten' as const, input: { lastDay: '2027-01-31', ...(consent ? { consent } : {}) } });
    await expect(s.change(voucherId, earlier('Agreed by phone'), s.manager)).rejects.toMatchObject(refusal('ADJUSTMENT_FORBIDDEN'));
    await expect(s.change(voucherId, earlier())).rejects.toMatchObject(refusal('ADJUSTMENT_CONSENT_REQUIRED'));
    await s.change(voucherId, earlier('Agreed by phone'));
    expect((await s.voucher(voucherId)).effectiveExpiresAt).toBe(bangkok('2027-02-01T00:00:00'));
  });

  it('waits for a manager when a cashier asks, and does what the manager says', async () => {
    const s = await voucherDesk();
    const { voucherId } = await s.sell();
    const ask = async (amount: number) => {
      const asked = await s.change(voucherId, { kind: 'addGoodwill', input: { amount } }, s.cashier);
      if (asked.status !== 'approvalRequired') throw new Error('Expected a request');
      return asked.requestId;
    };
    const goodwill = async () => (await s.voucher(voucherId)).goodwillBalance;
    const { approve, cancel, reject } = api.pos.staffApprovals;
    await expect(s.cashier.mutation(approve, { requestId: await ask(100_00) })).rejects.toMatchObject(refusal('not_authorized'));
    const [request] = await s.t.run(ctx => ctx.db.query('staffApprovalRequests').collect());
    expect(await s.manager.mutation(reject, { requestId: request._id, reason: 'Not today' })).toEqual({ status: 'rejected' });
    await s.cashier.mutation(cancel, { requestId: await ask(200_00) });
    expect(await goodwill()).toBe(0);
    const requestId = await ask(300_00);
    expect(await s.manager.mutation(approve, { requestId })).toMatchObject({ status: 'applied', replayed: false });
    expect(await s.manager.mutation(approve, { requestId })).toMatchObject({ replayed: true });
    expect(await goodwill()).toBe(300_00);
  });

  it('leaves a request to managers of the voucher\'s own branch', async () => {
    const s = await voucherDesk();
    const { voucherId } = await s.sell();
    await s.t.run(async ctx => {
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'manager@example.com')).unique())!;
      await ctx.db.patch(grant._id, { branchIds: [s.branches.town] });
    });
    const asked = await s.change(voucherId, { kind: 'addGoodwill', input: { amount: 100_00 } }, s.cashier);
    if (asked.status !== 'approvalRequired') throw new Error('Expected a request');
    for (const answer of [api.pos.staffApprovals.approve, api.pos.staffApprovals.reject]) {
      await expect(s.manager.mutation(answer, { requestId: asked.requestId })).rejects.toMatchObject(refusal('ADJUSTMENT_TARGET_MISSING'));
    }
    expect(await s.voucher(voucherId)).toMatchObject({ goodwillBalance: 0 });
  });

  it('opens from a guest\'s profile for a manager only: a cashier needs the code or the receipt', async () => {
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    const s = await voucherDesk();
    const mia = await s.guest('Mia');
    const { voucherId } = await s.sell({ customerId: mia });
    await s.t.run(async ctx => {
      for (const grant of await ctx.db.query('staffGrants').collect()) {
        if (grant.role !== 'owner') await ctx.db.patch(grant._id, { customerAccess: [...CUSTOMER_PERMISSIONS] });
      }
    });
    const profile = async (who: typeof s.owner) => (await who.query(api.pos.customerMoney.balances, { customerId: mia, today: '2026-12-27' })).items;
    expect(await profile(s.manager)).toMatchObject([{ kind: 'voucher', voucherId }]);
    const [seen] = await profile(s.cashier);
    expect(seen).toMatchObject({ kind: 'voucher', balance: 1_000_00, voucherId: null });
    expect(JSON.stringify(seen)).not.toContain(voucherId);
  });

  it('shows each person what they may do', async () => {
    const s = await voucherDesk();
    const { voucherId } = await s.sell();
    const edits = async (who: typeof s.owner) => (await s.sheet(voucherId, who))!.edits.map(edit => `${edit.kind}:${edit.route}`);
    expect(await edits(s.cashier)).toEqual(['rename:direct', 'extend:approval', 'pause:approval', 'addGoodwill:approval']);
    expect(await edits(s.manager)).toEqual(['rename:direct', 'extend:direct', 'pause:direct', 'addGoodwill:direct', 'reissue:direct', 'disable:direct']);
    expect(await edits(s.owner)).toContain('shorten:direct');
  });
});

describe('the gift slip', () => {
  it('names the business from Settings, and is gone once nothing is left', async () => {
    const s = await voucherDesk();
    await s.t.run(ctx => ctx.db.insert('siteSettings', { key: 'default', businessName: 'Palm Bay Resort', updatedAt: 1, updatedByEmail: 'owner@example.com' }));
    const { orderId, voucherId, code } = await s.sell();
    const usedUp = async () => (await s.view(orderId)).commerce!.issuedBenefits.some(benefit => 'usedUp' in benefit);
    expect(await s.slip(voucherId)).toMatchObject({ businessName: 'Palm Bay Resort', amount: 1_000_00 });
    expect([(await s.sheet(voucherId))!.slip, await usedUp()]).toEqual([true, false]);
    const spend = await s.bill(1_000_00);
    await s.enter(spend, code);
    await s.pay(spend, [{ voucherId, paid: 1_000_00, goodwill: 0 }]);
    expect([(await s.sheet(voucherId))!.slip, await usedUp()]).toEqual([false, true]);
    await expect(s.slip(voucherId)).rejects.toMatchObject(refusal('SLIP_CLOSED'));
  });

  it('opens for a cashier on the day the code was made, and for a manager later, and says who opened it', async () => {
    const s = await voucherDesk();
    const { orderId, voucherId, code } = await s.sell({ forWhom: { name: 'Aunt Dao' } });
    expect(await s.slip(voucherId, s.cashier)).toMatchObject({ code, amount: 1_000_00, name: 'Aunt Dao' });
    s.at(NOON + 86_400_000);
    expect(await s.sheet(voucherId, s.cashier)).toMatchObject({ slip: false, slipNeedsManager: true });
    expect(await s.sheet(voucherId, s.manager)).not.toHaveProperty('slipNeedsManager');
    await expect(s.slip(voucherId, s.cashier)).rejects.toMatchObject(refusal('NEEDS_MANAGER'));
    expect((await s.slip(voucherId, s.manager)).code).toBe(code);
    const opened = (await s.owner.query(api.pos.orders.orderHistory, { orderId, paginationOpts: { numItems: 50, cursor: null } })).page.filter(row => row.kind === 'voucher_slip');
    expect(opened.map(row => row.actor)).toEqual(['manager@example.com', 'cashier@example.com']);
    expect(JSON.stringify(opened)).not.toContain(code);
  });
});

it('shows in the wallet of the guest it was sold for, with what is left and without its code', async () => {
  const s = await voucherDesk();
  const nicha = await s.owner.mutation(api.pos.customers.createCustomer, { name: 'Nicha', email: 'nicha@example.com' });
  const guest = s.t.withIdentity({ tokenIdentifier: 'https://clerk.test|nicha', subject: 'nicha', issuer: 'https://clerk.test', email: 'nicha@example.com', emailVerified: true });
  await guest.mutation(api.pos.guestAccount.claim, {});
  const { voucherId, code } = await s.sell({ customerId: nicha });
  // Only a name on the slip: that voucher is nobody's until somebody brings its code.
  const named = await s.sell({ customerId: nicha, forWhom: { name: 'Aunt Dao' } });
  const next = await s.bill(300_00);
  await s.enter(next, code);
  await s.pay(next, [{ voucherId, paid: 300_00, goodwill: 0 }]);
  const wallet = (await guest.query(api.pos.guestAccount.wallet, { today: '2026-12-27' }))!;
  expect(wallet.items).toMatchObject([{ kind: 'voucher', label: `GV-••••-${code.slice(-4)}`, balance: 700_00, total: 1_000_00, state: 'active', expiresAt: bangkok('2027-12-28T00:00:00') }]);
  for (const secret of [code, named.code, voucherId]) expect(JSON.stringify(wallet)).not.toContain(secret);
});

it('tells nothing to someone who is not staff', async () => {
  const s = await voucherDesk();
  await expect(s.t.query(onOrder, { orderId: await s.bill(100_00) })).rejects.toMatchObject(refusal('not_authenticated'));
});

describe('an invite reward', () => {
  /** The desk, with rewards issued the way the referral programme issues them. */
  async function desk() {
    const s = await voucherDesk();
    let sources = 0;
    const reward = (customerId: Id<'customers'>, amount: number, days: number, branchId = s.branches.main) => s.t.run(async ctx => {
      const settings = await readCommerceSettings(ctx);
      const creditId = await ctx.db.insert('affiliateCredits', {
        sourceKey: `order:reward-${++sources}`, snapshot: { capturedAt: NOON, candidates: [], flags: [] }, state: 'approved',
        eligibleNet: amount, approvedNet: amount, eligible: true, revision: 1, createdAt: NOON, updatedAt: NOON,
      });
      return await issueReferralCredit(ctx, {
        customerId, amount, expiresAt: Date.now() + days * 86_400_000, creditId, actor: 'system:test',
        commerce: { branchId, settingsRevision: settings.revision, terms: commerceTermsOf(settings) },
      });
    });
    const offered = async (orderId: Id<'orders'>, who?: typeof s.owner) => ((await s.onBill(orderId, who)).rewards ?? []).map(row => [row.voucherId, row.goodwill]);
    return { ...s, reward, offered };
  }

  it('is offered on its guest\'s bill, the soonest end first, and pays as a discount', async () => {
    const s = await desk();
    const mia = await s.guest('Mia');
    const later = await s.reward(mia, 500_00, 90), sooner = await s.reward(mia, 200_00, 30);
    const orderId = await s.bill(600_00, mia);
    expect(await s.offered(orderId)).toEqual([[sooner, 200_00], [later, 500_00]]);
    // Offered only: the bill owes the same until staff choose it.
    expect((await s.view(orderId)).totals.due).toBe(600_00);
    expect(await s.pay(orderId, [{ voucherId: sooner, paid: 0, goodwill: 200_00 }])).toMatchObject({ status: 'settled' });
    expect((await s.voucher(sooner)).goodwillBalance).toBe(0);
    expect((await s.view(orderId)).payments.map(row => row.amount)).toEqual([400_00]);
    expect(await s.offered(await s.bill(600_00, mia))).toEqual([[later, 500_00]]);
  });

  it('pays nobody else\'s bill, whoever holds its id, and follows its guest through a merge', async () => {
    const s = await desk();
    const mia = await s.guest('Mia'), noi = await s.guest('Noi'), kept = await s.guest('Mia Again');
    const voucherId = await s.reward(mia, 200_00, 30);
    const part = [{ voucherId, paid: 0, goodwill: 200_00 }];
    const [walkIn, others] = [await s.bill(600_00), await s.bill(600_00, noi)];
    for (const orderId of [walkIn, others]) {
      expect(await s.offered(orderId)).toEqual([]);
      expect(await s.start(orderId, part)).toMatchObject({ status: 'refused' });
    }
    await s.t.run(ctx => ctx.db.patch(mia, { mergedInto: kept }));
    const orderId = await s.bill(600_00, kept);
    expect(await s.offered(orderId)).toEqual([[voucherId, 200_00]]);
    expect(await s.pay(orderId, part)).toMatchObject({ status: 'settled' });
  });

  it('finishes a payment whose card was taken before its guest\'s profiles began to merge', async () => {
    const s = await desk();
    const mia = await s.guest('Mia'), kept = await s.guest('Mia Again');
    const voucherId = await s.reward(mia, 200_00, 30);
    const part = [{ voucherId, paid: 0, goodwill: 200_00 }];
    const [paid, next] = [await s.bill(600_00, mia), await s.bill(600_00, mia)];
    const started = await s.start(paid, part);
    await s.arm(started);
    await s.record(started, 'taken');
    await s.t.run(ctx => ctx.db.insert('customerMergeJobs', {
      sourceId: kept, destinationId: mia, reason: 'Same guest', actor: 'owner@example.com', status: 'running', movedOrders: 0, movedBookings: 0, createdAt: 1, updatedAt: 1,
      before: { sourceId: kept, destinationId: mia, source: { name: 'Mia Again' }, destination: { name: 'Mia' } },
    }));
    expect(await s.start(next, part)).toMatchObject({ status: 'refused', code: 'credit_merging' });
    expect(await s.settle(started)).toMatchObject({ status: 'settled' });
    expect((await s.voucher(voucherId)).goodwillBalance).toBe(0);
  });

  it('is not offered once it ended, at another branch, or to staff who may not open the guest', async () => {
    const s = await desk();
    const mia = await s.guest('Mia');
    // The next day: a guest made today is open to everyone.
    const today = NOON + 86_400_000;
    s.at(today);
    await s.reward(mia, 100_00, 1, s.branches.town);
    const voucherId = await s.reward(mia, 200_00, 1);
    const orderId = await s.bill(600_00, mia);
    expect(await s.offered(orderId, s.cashier)).toEqual([[voucherId, 200_00]]);
    await s.t.run(async ctx => {
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'cashier@example.com')).unique())!;
      await ctx.db.patch(grant._id, { customerAccess: CUSTOMER_PERMISSIONS.filter(key => key !== 'openAll') });
    });
    expect(await s.offered(orderId, s.cashier)).toEqual([]);
    s.at(today + 86_400_000);
    expect(await s.offered(orderId)).toEqual([]);
    expect(await s.start(orderId, [{ voucherId, paid: 0, goodwill: 200_00 }])).toMatchObject(cannotPay);
  });
});
