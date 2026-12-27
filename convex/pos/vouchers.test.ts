// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bangkok, NOON, refusal, voucherDesk } from '../../tests/support/voucher-desk-fixture';
import { api, internal } from '../_generated/api';
import { CUSTOMER_PERMISSIONS } from '../shared/customerPermissions';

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

    await s.change(january.voucherId, { kind: 'extend', input: { lastDay: '2027-03-31' } });
    expect((await figures()).thisMonth).toEqual(none);
    await expect(figures(s.cashier)).rejects.toThrow();
  });

  it('moves later by the days a voucher was paused', async () => {
    const s = await voucherDesk();
    const { voucherId, code } = await s.sell();
    await s.change(voucherId, { kind: 'pause', input: {} });
    expect(await s.enter(await s.bill(100_00), code)).toEqual(no('VOUCHER_PAUSED'));
    s.at(NOON + 10 * 86_400_000);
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
  it('opens for a cashier on the day the code was made, and for a manager later, and says who opened it', async () => {
    const s = await voucherDesk();
    const { orderId, voucherId, code } = await s.sell({ forWhom: { name: 'Aunt Dao' } });
    expect(await s.slip(voucherId, s.cashier)).toMatchObject({ code, amount: 1_000_00, name: 'Aunt Dao' });
    s.at(NOON + 86_400_000);
    expect((await s.sheet(voucherId, s.cashier))!.slip).toBe(false);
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
