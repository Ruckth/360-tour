import { describe, expect, it } from 'vitest';
import { orderTotals, lineCouponDiscount, lineNet } from './orderMath';
import type { CouponRules } from './offers';
import type { Id } from '../_generated/dataModel';
import { couponAllocationProblem, evaluateOrderCoupon, isCouponEligibleLine, parseCouponInput, posCouponMessage, type PosCouponLine, type PosCouponProblem } from './posCoupons';

const spa500: CouponRules = {
  code: 'DCNT-SPA-500', version: 1, status: 'active', benefit: { kind: 'fixed', amount: 50000 }, scope: 'services',
  bookFrom: '2026-11-01', bookTo: '2026-12-31', minEligibleSubtotal: 150000, used: 14, discountGranted: 700000,
};
const l10: CouponRules = {
  code: 'DCNT-L-10', version: 1, status: 'active', benefit: { kind: 'percent', percent: 1000 },
  scope: 'accommodation_and_services', used: 22, discountGranted: 900000,
};
const massage: PosCouponLine = { id: 'massage', kind: 'service', unitPrice: 120000, qty: 1 };
const footSpa: PosCouponLine = { id: 'foot', kind: 'appointment', unitPrice: 60000, qty: 1 };
const stay: PosCouponLine = { id: 'stay', kind: 'booking', unitPrice: 3000000, qty: 1, deposit: 1000000 };
const basket: PosCouponLine = { id: 'basket', kind: 'extra', unitPrice: 45000, qty: 2 };
const today = '2026-11-07';

describe('evaluateOrderCoupon', () => {
  it('splits SPA-500 across spa rows in satang, ฿333.33 + ฿166.67', () => {
    expect(evaluateOrderCoupon({ lines: [massage, footSpa], coupon: spa500, today })).toEqual({
      ok: true, discount: 50000, capped: false, eligibleSubtotal: 180000,
      allocation: [{ lineId: 'massage', discount: 33333 }, { lineId: 'foot', discount: 16667 }],
    });
  });

  it('never discounts stays, extras, rooms or fee rows', () => {
    const fee: PosCouponLine = { id: 'fee', kind: 'extra', unitPrice: 60000, qty: 1, fee: { kind: 'no_show' } };
    const room: PosCouponLine = { id: 'room', kind: 'room', unitPrice: 450000, qty: 2 };
    expect([stay, basket, fee, room].some(isCouponEligibleLine)).toBe(false);
    const result = evaluateOrderCoupon({ lines: [stay, massage, basket, fee, room, footSpa], coupon: l10, today });
    expect(result).toMatchObject({ ok: true, discount: 18000, eligibleSubtotal: 180000 });
    expect(result.ok && result.allocation.map((share) => share.lineId)).toEqual(['massage', 'foot']);
  });

  it('explains a minimum in baht', () => {
    expect(evaluateOrderCoupon({ lines: [footSpa, basket], coupon: spa500, today })).toEqual({
      ok: false, problem: { code: 'min_subtotal', minEligibleSubtotal: 150000, eligibleSubtotal: 60000 },
    });
  });

  it('applies after the staff discount', () => {
    const discounted: PosCouponLine = { ...massage, discount: { type: 'amount', value: 20000 } };
    expect(evaluateOrderCoupon({ lines: [discounted], coupon: l10, today })).toMatchObject({ ok: true, discount: 10000 });
  });

  it('runs in satang when a row has satang', () => {
    const odd: PosCouponLine = { id: 'odd', kind: 'service', unitPrice: 123450, qty: 1 };
    expect(evaluateOrderCoupon({ lines: [odd, massage], coupon: l10, today })).toEqual({
      ok: true, discount: 24345, capped: false, eligibleSubtotal: 243450,
      allocation: [{ lineId: 'odd', discount: 12345 }, { lineId: 'massage', discount: 12000 }],
    });
  });

  it('caps at the remaining budget, satang counters included', () => {
    const budget = { ...spa500, discountBudget: 730000, discountGranted: 700050 };
    expect(evaluateOrderCoupon({ lines: [massage, footSpa], coupon: budget, today })).toMatchObject({ ok: true, discount: 29950, capped: true });
  });

  it('refuses stays-only, villa-limited and already-used coupons', () => {
    expect(evaluateOrderCoupon({ lines: [massage], coupon: { ...l10, scope: 'accommodation' }, today })).toEqual({ ok: false, problem: { code: 'nothing_eligible' } });
    expect(evaluateOrderCoupon({ lines: [massage], coupon: { ...l10, propertySlugs: ['mossbell'] }, today })).toEqual({ ok: false, problem: { code: 'villa_only' } });
    expect(evaluateOrderCoupon({ lines: [massage], coupon: l10, today, usedOnAttachedStay: true })).toEqual({ ok: false, problem: { code: 'already_on_stay' } });
  });

  it('reports engine problems first', () => {
    expect(evaluateOrderCoupon({ lines: [massage], coupon: { ...l10, status: 'paused' }, today })).toEqual({ ok: false, problem: { code: 'not_active' } });
    expect(evaluateOrderCoupon({ lines: [massage], coupon: { ...l10, usageLimit: 22 }, today })).toEqual({ ok: false, problem: { code: 'sold_out' } });
    expect(evaluateOrderCoupon({ lines: [massage], coupon: spa500, today: '2027-01-01' })).toEqual({ ok: false, problem: { code: 'expired', endedOn: '2026-12-31' } });
    expect(evaluateOrderCoupon({ lines: [stay, basket], coupon: l10, today })).toEqual({ ok: false, problem: { code: 'nothing_eligible' } });
  });

  it('a stored share reconciles with orderMath', () => {
    const lines = [{ ...massage, couponDiscount: 33333 }, { ...footSpa, couponDiscount: 16667 }, stay];
    expect(orderTotals(lines)).toMatchObject({ subtotal: 3180000, discount: 50000, coupon: 50000, total: 3130000, deposit: 1000000, due: 2130000 });
    expect(lineNet(lines[0])).toBe(86667);
    // A share never exceeds what the staff discount leaves.
    expect(lineCouponDiscount({ unitPrice: 30000, qty: 1, discount: { type: 'amount', value: 25000 }, couponDiscount: 10000 })).toBe(5000);
  });
});

describe('parseCouponInput', () => {
  const site = 'https://book.auralis.example';
  it.each([
    ['dcnt-spa-500 ', { kind: 'code', code: 'DCNT-SPA-500' }],
    ['https://book.auralis.example/en/booking?coupon=dcnt-f1-20', { kind: 'code', code: 'DCNT-F1-20' }],
    ['https://book.auralis.example/q1', { kind: 'slug', slug: 'q1' }],
    ['book.auralis.example/q1', { kind: 'slug', slug: 'q1' }],
    ['/r/anna', { kind: 'slug', slug: 'r/anna' }],
    ['https://book.auralis.example/en/booking?mk=f1', { kind: 'slug', slug: 'f1' }],
    ['https://evil.example/q1?coupon=DCNT-SPA-500', { kind: 'invalid', reason: 'outside_link' }],
    ['https://book.auralis.example/rooms/mossbell', { kind: 'invalid', reason: 'no_offer' }],
    ['   ', { kind: 'invalid', reason: 'empty' }],
  ])('%s', (raw, expected) => expect(parseCouponInput(raw, site)).toEqual(expected));
});

it('has a staff message for every problem', () => {
  expect(posCouponMessage({ code: 'min_subtotal', minEligibleSubtotal: 150000, eligibleSubtotal: 60000 })).toBe('Eligible items come to ฿600. This coupon needs at least ฿1,500.');
  expect(posCouponMessage({ code: 'expired', endedOn: '2026-12-31' })).toBe('This coupon ended on 31 Dec 2026.');
});

it('keeps a remaining half-baht budget spendable', () => {
  const nearlySpent = { ...spa500, discountBudget: 750000, discountGranted: 749950 };
  expect(evaluateOrderCoupon({ lines: [massage, footSpa], coupon: nearlySpent, today })).toMatchObject({ ok: true, discount: 50, capped: true, allocation: [{ lineId: 'massage', discount: 33 }, { lineId: 'foot', discount: 17 }] });
});

describe('refuses rather than gives a zero or oversized discount', () => {
  it('refuses a stays-only coupon at the desk before any other check', () => {
    const expiredStays: CouponRules = { ...l10, scope: 'accommodation', bookTo: '2026-01-01' };
    expect(evaluateOrderCoupon({ lines: [massage], coupon: expiredStays, today })).toEqual({ ok: false, problem: { code: 'nothing_eligible' } });
  });

  it('refuses an order above the quote limit', () => {
    const huge: PosCouponLine = { id: 'huge', kind: 'service', unitPrice: 9_000_000_001, qty: 1 };
    expect(evaluateOrderCoupon({ lines: [huge], coupon: l10, today })).toEqual({ ok: false, problem: { code: 'order_too_large' } });
    const limit: PosCouponLine = { id: 'limit', kind: 'service', unitPrice: 9_000_000_000, qty: 1 };
    expect(evaluateOrderCoupon({ lines: [limit], coupon: l10, today })).toMatchObject({ ok: true });
  });

  it('refuses a discount that rounds to nothing, naming a spent cap as the budget', () => {
    const tiny: CouponRules = { ...l10, benefit: { kind: 'percent', percent: 1 } };
    const cheap: PosCouponLine = { id: 'cheap', kind: 'service', unitPrice: 4999, qty: 1 };
    expect(evaluateOrderCoupon({ lines: [cheap], coupon: tiny, today })).toEqual({ ok: false, problem: { code: 'nothing_eligible' } });
    expect(evaluateOrderCoupon({ lines: [massage], coupon: { ...spa500, maxSaving: 0, minEligibleSubtotal: 0 }, today })).toEqual({ ok: false, problem: { code: 'budget_used' } });
  });
});

describe('shop W12a item kinds at the till', () => {
	const shop: CouponRules = { ...l10, code: 'SHOP-10', eligibleKinds: ['service', 'addon', 'product'] };
	const pouch: PosCouponLine = { id: 'pouch', kind: 'product', unitPrice: 30005, qty: 2, currency: 'THB' };
	const cake: PosCouponLine = { id: 'cake', kind: 'extra', unitPrice: 250000, qty: 1, addOn: true };
	const custom: PosCouponLine = { id: 'custom', kind: 'extra', unitPrice: 80000, qty: 1 };
	const gift: PosCouponLine = { id: 'gift', kind: 'voucher', unitPrice: 500000, qty: 1 };
	const pack: PosCouponLine = { id: 'pack', kind: 'package', unitPrice: 400000, qty: 1 };
	const fee: PosCouponLine = { id: 'fee', kind: 'extra', unitPrice: 60000, qty: 1, fee: { kind: 'no_show' }, addOn: true };
	const branch = 'branch-a' as Id<'branches'>;

	it('splits one code over services, add-ons and products to the satang, never gift value, packages, fees or typed charges', () => {
		const lines = [stay, massage, pouch, cake, custom, gift, pack, fee];
		const result = evaluateOrderCoupon({ lines, coupon: shop, today });
		expect(result).toEqual({
			ok: true, discount: 43001, capped: false, eligibleSubtotal: 430010,
			allocation: [{ lineId: 'massage', discount: 12000 }, { lineId: 'pouch', discount: 6001 }, { lineId: 'cake', discount: 25000 }],
		});
		if (!result.ok) throw new Error('Expected a discount');
		expect(couponAllocationProblem(lines, shop, result.allocation, result.discount)).toBeNull();
		const shares = new Map(result.allocation.map(share => [share.lineId, share.discount]));
		expect(orderTotals(lines.map(line => ({ ...line, couponDiscount: shares.get(line.id) }))).coupon).toBe(43001);
	});

	it('leaves a legacy services code exactly as before on the same order', () => {
		const result = evaluateOrderCoupon({ lines: [massage, pouch, cake, custom], coupon: l10, today });
		expect(result).toEqual({ ok: true, discount: 12000, capped: false, eligibleSubtotal: 120000, allocation: [{ lineId: 'massage', discount: 12000 }] });
	});

	it('names what the code covers when nothing on the order is covered', () => {
		const products = { ...shop, scope: 'services' as const, eligibleKinds: ['product' as const] };
		const problem: PosCouponProblem = { code: 'not_covered', covers: ['product'] };
		expect(evaluateOrderCoupon({ lines: [massage, custom, gift], coupon: products, today })).toEqual({ ok: false, problem });
		expect(posCouponMessage(problem)).toBe('This code is for products only.');
		// Checked before status and counters, so a refusal never hints at uses left.
		expect(evaluateOrderCoupon({ lines: [massage], coupon: { ...products, status: 'paused', usageLimit: 22 }, today })).toEqual({ ok: false, problem });
		const both = { ...shop, scope: 'accommodation_and_services' as const, eligibleKinds: ['addon' as const] };
		expect(evaluateOrderCoupon({ lines: [massage], coupon: both, today })).toEqual({ ok: false, problem: { code: 'not_covered', covers: ['stays', 'addon'] } });
		expect(posCouponMessage({ code: 'not_covered', covers: ['stays'] })).toBe('This code is for villa stays only.');
	});

	it('checks the branch and currency before the code is priced', () => {
		const limited = { ...shop, branchIds: [branch] };
		expect(evaluateOrderCoupon({ lines: [massage], coupon: limited, today })).toEqual({ ok: false, problem: { code: 'wrong_branch' } });
		expect(evaluateOrderCoupon({ lines: [massage], coupon: limited, today, branchId: 'branch-b' as Id<'branches'> })).toEqual({ ok: false, problem: { code: 'wrong_branch' } });
		expect(evaluateOrderCoupon({ lines: [massage], coupon: limited, today, branchId: branch })).toMatchObject({ ok: true, discount: 12000 });
		expect(evaluateOrderCoupon({ lines: [massage], coupon: shop, today, currency: 'USD' })).toEqual({ ok: false, problem: { code: 'wrong_currency' } });
		expect(evaluateOrderCoupon({ lines: [{ ...pouch, currency: 'USD' }], coupon: shop, today })).toEqual({ ok: false, problem: { code: 'wrong_currency' } });
		// A row the code can't discount never blocks it.
		expect(evaluateOrderCoupon({ lines: [massage, { ...custom, currency: 'USD' } as PosCouponLine], coupon: shop, today, currency: 'THB' })).toMatchObject({ ok: true });
		expect(posCouponMessage({ code: 'wrong_branch' })).toBe("This code can't be used at this branch.");
		expect(posCouponMessage({ code: 'wrong_currency' })).toBe('This code is for bills in Thai baht.');
	});

	it('refuses a split that puts any coupon on an uncovered row or does not add up', () => {
		const lines = [massage, pouch, gift, custom];
		expect(couponAllocationProblem(lines, shop, [{ lineId: 'massage', discount: 10000 }, { lineId: 'gift', discount: 1 }], 10001)).toBe('not_covered');
		expect(couponAllocationProblem(lines, shop, [{ lineId: 'massage', discount: 10000 }, { lineId: 'custom', discount: 500 }], 10500)).toBe('not_covered');
		expect(couponAllocationProblem(lines, l10, [{ lineId: 'pouch', discount: 100 }], 100)).toBe('not_covered');
		expect(couponAllocationProblem(lines, shop, [{ lineId: 'massage', discount: 10000 }, { lineId: 'gift', discount: 0 }], 10000)).toBeNull();
		expect(couponAllocationProblem(lines, shop, [{ lineId: 'massage', discount: 10000 }], 10001)).toBe('total_mismatch');
		expect(couponAllocationProblem(lines, shop, [{ lineId: 'massage', discount: 120001 }], 120001)).toBe('over_line');
		expect(couponAllocationProblem(lines, shop, [{ lineId: 'massage', discount: 0.5 }], 0.5)).toBe('invalid_share');
		expect(couponAllocationProblem(lines, shop, [{ lineId: 'massage', discount: -1 }], -1)).toBe('invalid_share');
		expect(couponAllocationProblem(lines, shop, [{ lineId: 'nope', discount: 1 }], 1)).toBe('unknown_line');
		expect(couponAllocationProblem(lines, shop, [{ lineId: 'massage', discount: 1 }, { lineId: 'massage', discount: 1 }], 2)).toBe('repeated_line');
	});
});
