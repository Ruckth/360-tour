import { describe, expect, it } from 'vitest';
import type { Id } from '../_generated/dataModel';
import { evaluateOffer, type CouponRules, type QuoteLine } from './offers';
import {
	couponCovers, couponCoversText, couponLineTarget, coveredItemKinds, isCouponLineCovered, normalizeCouponTargets,
	sameCouponCoverage, usesExpandedTargets,
} from './guestCouponScope';

describe('couponLineTarget', () => {
	it.each([
		[{ kind: 'service' }, 'service'],
		[{ kind: 'appointment' }, 'service'],
		[{ kind: 'product' }, 'product'],
		[{ kind: 'extra', addOn: true }, 'addon'],
		// A product or add-on whose price staff typed over is a hand-priced charge; services keep the legacy rule.
		[{ kind: 'product', priceOverride: { price: 25005 } }, null],
		[{ kind: 'extra', addOn: true, priceOverride: { price: 1 } }, null],
		[{ kind: 'service', priceOverride: { price: 60000 } }, 'service'],
		// Prices staff typed in by hand, fees, stays and face value are never a coupon target.
		[{ kind: 'extra' }, null],
		[{ kind: 'extra', addOn: true, fee: { kind: 'no_show' } }, null],
		[{ kind: 'appointment', fee: { kind: 'late_cancellation' } }, null],
		[{ kind: 'voucher' }, null],
		[{ kind: 'package' }, null],
		[{ kind: 'booking' }, null],
		[{ kind: 'room' }, null],
	] as const)('%j → %s', (line, target) => expect(couponLineTarget(line)).toBe(target));
});

describe('covered kinds', () => {
	it('keeps legacy versions to services, and stays-only versions to nothing', () => {
		expect(coveredItemKinds({ scope: 'services' })).toEqual(['service']);
		expect(coveredItemKinds({ scope: 'accommodation_and_services' })).toEqual(['service']);
		expect(coveredItemKinds({ scope: 'accommodation' })).toEqual([]);
		expect(coveredItemKinds({ scope: 'accommodation', eligibleKinds: ['product'] })).toEqual([]);
		expect(isCouponLineCovered({ kind: 'product' }, { scope: 'services' })).toBe(false);
		expect(isCouponLineCovered({ kind: 'product' }, { scope: 'services', eligibleKinds: ['product'] })).toBe(true);
		expect(isCouponLineCovered({ kind: 'service' }, { scope: 'services', eligibleKinds: ['product'] })).toBe(false);
	});

	it('names what a code covers for specific messages', () => {
		expect(couponCovers({ scope: 'accommodation' })).toEqual(['stays']);
		expect(couponCovers({ scope: 'services', eligibleKinds: ['service', 'product'] })).toEqual(['service', 'product']);
		expect(couponCovers({ scope: 'accommodation_and_services', eligibleKinds: ['addon'] })).toEqual(['stays', 'addon']);
		expect(couponCoversText(['stays'])).toBe('villa stays');
		expect(couponCoversText(['service', 'product'])).toBe('services and products');
		expect(couponCoversText(['stays', 'addon', 'product'])).toBe('villa stays, stay add-ons and products');
	});
});

describe('normalizeCouponTargets', () => {
	it('stores services alone as a legacy version, and kinds in a fixed order', () => {
		expect(normalizeCouponTargets({ scope: 'services', eligibleKinds: ['service'] })).toEqual({ ok: true });
		expect(normalizeCouponTargets({ scope: 'services' })).toEqual({ ok: true });
		expect(normalizeCouponTargets({ scope: 'services', eligibleKinds: ['product', 'service', 'product'] })).toEqual({ ok: true, eligibleKinds: ['service', 'product'] });
		expect(normalizeCouponTargets({ scope: 'services', branchIds: ['b2', 'b1', 'b2'] })).toEqual({ ok: true, branchIds: ['b1', 'b2'] });
		expect(normalizeCouponTargets({ scope: 'services', branchIds: [] })).toEqual({ ok: true });
	});

	it('refuses kinds without items, kinds on stays-only codes and branch limits on stays', () => {
		expect(normalizeCouponTargets({ scope: 'services', eligibleKinds: [] })).toEqual({ ok: false, problem: 'no_items' });
		expect(normalizeCouponTargets({ scope: 'accommodation', eligibleKinds: ['product'] })).toEqual({ ok: false, problem: 'items_without_scope' });
		expect(normalizeCouponTargets({ scope: 'accommodation_and_services', branchIds: ['b1'] })).toEqual({ ok: false, problem: 'branches_with_stays' });
		expect(normalizeCouponTargets({ scope: 'services', branchIds: Array.from({ length: 21 }, (_, i) => `b${i}`) })).toEqual({ ok: false, problem: 'too_many_branches' });
	});

	it('compares and detects expanded targets', () => {
		expect(usesExpandedTargets({})).toBe(false);
		expect(usesExpandedTargets({ branchIds: [] })).toBe(false);
		expect(usesExpandedTargets({ eligibleKinds: ['product'] })).toBe(true);
		expect(usesExpandedTargets({ branchIds: ['b1'] })).toBe(true);
		expect(sameCouponCoverage({ scope: 'services', eligibleKinds: ['service', 'product'] }, { scope: 'services', eligibleKinds: ['product', 'service'] })).toBe(true);
		expect(sameCouponCoverage({ scope: 'services', eligibleKinds: ['product'] }, { scope: 'services' })).toBe(false);
		expect(sameCouponCoverage({ scope: 'services', branchIds: [] }, { scope: 'services' })).toBe(true);
		// Widening a products code to stays and products is a different coverage, though the kinds match.
		expect(sameCouponCoverage({ scope: 'accommodation_and_services', eligibleKinds: ['product'] }, { scope: 'services', eligibleKinds: ['product'] })).toBe(false);
	});
});

describe('offer engine with item kinds', () => {
	const coupon = (rules: Partial<CouponRules>): CouponRules => ({
		code: 'SHOP-10', version: 1, status: 'active', benefit: { kind: 'percent', percent: 1000 }, scope: 'services', used: 0, discountGranted: 0, ...rules,
	});
	const stay: QuoteLine = { id: 'accommodation', kind: 'accommodation', propertySlug: 'villa', checkIn: '2026-11-10', checkOut: '2026-11-12', nights: 2, amount: 900000 };
	const massage: QuoteLine = { id: 'service-0', kind: 'service', label: 'Massage', amount: 120000 };
	const today = '2026-11-07';

	it('discounts service lines only when the version covers services', () => {
		expect(evaluateOffer({ lines: [massage], directDiscountPercent: 0, today, coupon: coupon({}) })).toMatchObject({ couponStatus: 'applied', couponDiscount: 12000 });
		expect(evaluateOffer({ lines: [massage], directDiscountPercent: 0, today, coupon: coupon({ eligibleKinds: ['service', 'product'] }) })).toMatchObject({ couponStatus: 'applied', couponDiscount: 12000 });
		expect(evaluateOffer({ lines: [massage], directDiscountPercent: 0, today, coupon: coupon({ eligibleKinds: ['product'] }) })).toMatchObject({ couponStatus: 'invalid', problem: { code: 'nothing_eligible' } });
	});

	it('keeps stays priced as before for stays-and-items codes', () => {
		const both = coupon({ scope: 'accommodation_and_services', eligibleKinds: ['product'] });
		expect(evaluateOffer({ lines: [stay, massage], directDiscountPercent: 0, today, coupon: both })).toMatchObject({
			couponStatus: 'applied', couponDiscount: 90000, allocation: [{ lineId: 'accommodation', discount: 90000 }, { lineId: 'service-0', discount: 0 }],
		});
		const legacy = coupon({ scope: 'accommodation_and_services' });
		expect(evaluateOffer({ lines: [stay, massage], directDiscountPercent: 0, today, coupon: legacy })).toMatchObject({ couponDiscount: 102000 });
	});

	it('refuses an expanded THB code on a stay priced in another currency, and leaves legacy codes as they were', () => {
		const fixed = { benefit: { kind: 'fixed' as const, amount: 5000 }, scope: 'accommodation_and_services' as const };
		const expanded = coupon({ ...fixed, eligibleKinds: ['product'] });
		expect(evaluateOffer({ lines: [stay], directDiscountPercent: 0, today, coupon: expanded, currency: 'USD' })).toMatchObject({ couponStatus: 'invalid', problem: { code: 'wrong_property' }, total: 900000 });
		expect(evaluateOffer({ lines: [stay], directDiscountPercent: 0, today, coupon: expanded, currency: 'THB' })).toMatchObject({ couponStatus: 'applied', total: 895000 });
		expect(evaluateOffer({ lines: [stay], directDiscountPercent: 0, today, coupon: coupon(fixed), currency: 'USD' })).toMatchObject({ couponStatus: 'applied', total: 895000 });
		// Frozen bookings reprice without a currency, as before.
		expect(evaluateOffer({ lines: [stay], directDiscountPercent: 0, today, coupon: expanded })).toMatchObject({ couponStatus: 'applied' });
	});

	it('never prices a branch-limited code on quote lines, which carry no branch', () => {
		expect(evaluateOffer({ lines: [massage], directDiscountPercent: 0, today, coupon: coupon({ branchIds: ['b1' as Id<'branches'>] }) }))
			.toMatchObject({ couponStatus: 'invalid', problem: { code: 'nothing_eligible' } });
	});
});
