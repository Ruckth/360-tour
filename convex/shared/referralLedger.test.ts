import { describe, expect, it } from 'vitest';
import type { Id } from '../_generated/dataModel';
import {
  basisAmount, categoryShares, claimantClass, claimantCount, expectedFor, guestEarn, initialStage, nextStage,
  pickWinner, releaseAtFor, resortYear, splitByWeight, splitSale, type Claim,
} from './referralLedger';
import { PROGRAMME_DEFAULTS, type ProgrammeSettings } from './referralProgram';

const partnerId = 'k_partner' as Id<'marketingAffiliates'>;
const guestId = 'k_guest' as Id<'customers'>;
const edit = (fn: (s: ProgrammeSettings) => void): ProgrammeSettings => {
  const copy = structuredClone(PROGRAMME_DEFAULTS);
  fn(copy);
  return copy;
};

describe('basis and categories', () => {
  it('takes the included 7% VAT off for the net basis, only on the money that carries VAT', () => {
    expect(basisAmount(107_000, 'net')).toBe(100_000);
    expect(basisAmount(107_000, 'gross')).toBe(107_000);
    expect(basisAmount(-5, 'net')).toBe(0);
    // ฿1,000 VAT-exempt plus ฿1,070 with VAT: only the ฿70 VAT comes off.
    expect(basisAmount(207_000, 'net', 107_000)).toBe(200_000);
    expect(basisAmount(100_000, 'net', 0)).toBe(100_000);
  });

  it('splits money into whole satang that always add up, the remainder to the largest part', () => {
    expect(splitByWeight(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitByWeight(101, [1, 1])).toEqual([51, 50]);
    expect(splitByWeight(100, [1, 2, 1])).toEqual([25, 50, 25]);
    expect(splitByWeight(101, [1, 3])).toEqual([25, 76]);
    expect(splitByWeight(100, [0, 0])).toEqual([0, 0]);
    expect(splitByWeight(-5, [1, 1])).toEqual([0, 0]);
  });

  it('splits a mixed order by line net share and leaves packages out', () => {
    expect(categoryShares([
      { kind: 'room', net: 200_000 }, { kind: 'service', net: 100_000 }, { kind: 'product', net: 50_000 },
      { kind: 'package', net: 50_000 },
    ], 360_000)).toEqual([
      { category: 'stays', net: 180_000, taxable: 180_000 },
      { category: 'spa', net: 90_000, taxable: 90_000 },
      { category: 'dining', net: 45_000, taxable: 45_000 },
    ]);
    expect(categoryShares([{ kind: 'booking', net: 0 }], 0)).toEqual([{ category: 'stays', net: 0, taxable: 0 }]);
    expect(categoryShares([{ kind: 'voucher', net: 100 }], 100)).toEqual([]);
    // Thirds of ฿1: the parts still add up to the money collected.
    const thirds = categoryShares([{ kind: 'room', net: 1 }, { kind: 'service', net: 1 }, { kind: 'extra', net: 1 }], 100);
    expect(thirds.map(share => share.net)).toEqual([34, 33, 33]);
  });

  it('splits by what each line still holds after its own refunds', () => {
    const massage = { kind: 'service', net: 200_000 };
    const extras = { kind: 'extra', net: 200_000 };
    expect(categoryShares([massage, { ...extras, refunded: 200_000 }], 200_000)).toEqual([
      { category: 'spa', net: 200_000, taxable: 200_000 }, { category: 'dining', net: 0, taxable: 0 },
    ]);
    expect(categoryShares([{ ...massage, refunded: 200_000 }, extras], 200_000)).toEqual([
      { category: 'spa', net: 0, taxable: 0 }, { category: 'dining', net: 200_000, taxable: 200_000 },
    ]);
  });

  it('keeps VAT-exempt lines out of the VAT', () => {
    const split = splitSale([{ kind: 'room', net: 107_000 }, { kind: 'stay_addon', net: 100_000, taxable: 0 }, { kind: 'voucher', net: 50_000, taxable: 0 }], 257_000);
    expect(split).toEqual({ shares: [{ category: 'stays', net: 207_000, taxable: 107_000 }], taxable: 107_000 });
    expect(splitSale([], 5_000)).toEqual({ shares: [], taxable: 5_000 });
  });
});

describe('expected commission', () => {
  it('pays each category at its rate on the basis, nothing under the minimum', () => {
    const settings = edit(s => {
      s.partners.types.push({ id: 'boat', name: 'Boats', note: '', rates: { stays: { kind: 'fixed', amount: 30_000 }, spa: { kind: 'percent', bps: 1000 }, dining: { kind: 'off' } } });
    });
    const payee = { kind: 'partner' as const, affiliateId: partnerId };
    const shares = [{ category: 'stays' as const, net: 214_000 }, { category: 'spa' as const, net: 107_000 }, { category: 'dining' as const, net: 10_700 }];
    expect(expectedFor({ payee, partnerType: 'boat', shares, net: 331_700 }, settings)).toEqual({
      hasTerms: true,
      expected: 40_000,
      parts: [
        { category: 'stays', net: 214_000, rate: { kind: 'fixed', amount: 30_000 }, amount: 30_000 },
        { category: 'spa', net: 107_000, rate: { kind: 'percent', bps: 1000 }, amount: 10_000 },
        { category: 'dining', net: 10_700, rate: { kind: 'off' }, amount: 0 },
      ],
    });
    const gross = edit(s => { s.partners.basis = 'gross'; });
    expect(expectedFor({ payee, partnerType: 'creator', shares: [{ category: 'stays', net: 107_000 }], net: 107_000 }, gross).expected).toBe(8_560);
    const minimum = edit(s => { s.partners.minBooking = 200_000; });
    expect(expectedFor({ payee, partnerType: 'creator', shares: [{ category: 'stays', net: 107_000 }], net: 107_000 }, minimum)).toMatchObject({ expected: 0, hasTerms: true });
    expect(expectedFor({ payee, partnerType: 'driver', shares: [{ category: 'stays', net: 107_000 }], net: 107_000 }, PROGRAMME_DEFAULTS)).toMatchObject({ expected: 0, hasTerms: false });
    expect(expectedFor({ payee, shares: [{ category: 'stays', net: 107_000 }], net: 107_000 }, PROGRAMME_DEFAULTS)).toMatchObject({ hasTerms: false });
  });

  it('pays one fixed amount a sale, the highest, plus percent parts per category', () => {
    const settings = edit(s => {
      s.partners.types.push({ id: 'van', name: 'Vans', note: '', rates: { stays: { kind: 'percent', bps: 500 }, spa: { kind: 'fixed', amount: 30_000 }, dining: { kind: 'fixed', amount: 10_000 } } });
    });
    const payee = { kind: 'partner' as const, affiliateId: partnerId };
    const shares = [{ category: 'stays' as const, net: 107_000 }, { category: 'spa' as const, net: 107_000 }, { category: 'dining' as const, net: 107_000 }];
    expect(expectedFor({ payee, partnerType: 'van', shares, net: 321_000 }, settings)).toEqual({
      hasTerms: true,
      expected: 35_000,
      parts: [
        { category: 'stays', net: 107_000, rate: { kind: 'percent', bps: 500 }, amount: 5_000 },
        { category: 'spa', net: 107_000, rate: { kind: 'fixed', amount: 30_000 }, amount: 30_000 },
        { category: 'dining', net: 107_000, rate: { kind: 'fixed', amount: 10_000 }, amount: 0 },
      ],
    });
    // A fixed part with nothing left pays nothing, so the next highest is paid.
    const refunded = [shares[0]!, { category: 'spa' as const, net: 0 }, shares[2]!];
    expect(expectedFor({ payee, partnerType: 'van', shares: refunded, net: 214_000 }, settings).parts.map(part => part.amount)).toEqual([5_000, 0, 10_000]);
  });

  it('takes VAT off only the money that carries it', () => {
    const payee = { kind: 'partner' as const, affiliateId: partnerId };
    // Desk: stays 5%. ฿1,070 room with VAT and a ฿1,000 VAT-exempt stay add-on: basis ฿2,000.
    expect(expectedFor({ payee, partnerType: 'desk', shares: [{ category: 'stays', net: 207_000, taxable: 107_000 }], net: 207_000 }, PROGRAMME_DEFAULTS).expected).toBe(10_000);
    const guest = { kind: 'guest' as const, customerId: guestId };
    const pct = edit(s => { s.invites.reward = { kind: 'percent', bps: 1000 }; });
    expect(expectedFor({ payee: guest, shares: [], net: 207_000, taxable: 107_000 }, pct).expected).toBe(20_000);
  });

  it('rewards the inviting guest fixed or by percent of the basis', () => {
    const payee = { kind: 'guest' as const, customerId: guestId };
    expect(expectedFor({ payee, shares: [], net: 107_000 }, PROGRAMME_DEFAULTS)).toEqual({ parts: [], expected: 50_000, hasTerms: true });
    const pct = edit(s => { s.invites.reward = { kind: 'percent', bps: 1000 }; });
    expect(expectedFor({ payee, shares: [], net: 107_000 }, pct).expected).toBe(10_000);
    const zero = edit(s => { s.invites.reward = { kind: 'fixed', amount: 0 }; });
    expect(expectedFor({ payee, shares: [], net: 107_000 }, zero).hasTerms).toBe(false);
    expect(expectedFor({ payee: null, shares: [], net: 107_000 }, PROGRAMME_DEFAULTS)).toEqual({ parts: [], expected: 0, hasTerms: false });
  });
});

describe('stages', () => {
  it('starts clean sales tracked, flagged or large ones in review and partners without terms tracked only', () => {
    const base = { hasPayee: true, hasTerms: true, flagged: false, overLimit: false, conflict: false, conflicts: 'prepick' as const };
    expect(initialStage(base)).toBe('tracked');
    expect(initialStage({ ...base, flagged: true })).toBe('review');
    expect(initialStage({ ...base, overLimit: true })).toBe('review');
    expect(initialStage({ ...base, conflict: true })).toBe('tracked');
    expect(initialStage({ ...base, conflict: true, conflicts: 'review' })).toBe('review');
    expect(initialStage({ ...base, hasTerms: false, flagged: true })).toBe('tracked_only');
    expect(initialStage({ ...base, hasPayee: false })).toBe('tracked_only');
  });

  it('moves through the lifecycle and voids closed sales only before payable', () => {
    expect(nextStage('review', { kind: 'approved', completed: false })).toBe('tracked');
    expect(nextStage('review', { kind: 'approved', completed: true })).toBe('on_hold');
    expect(nextStage('tracked_only', { kind: 'approved', completed: true })).toBe('tracked_only');
    expect(nextStage('review', { kind: 'rejected' })).toBe('void');
    expect(nextStage('tracked', { kind: 'completed' })).toBe('on_hold');
    expect(nextStage('on_hold', { kind: 'released', amount: 100 })).toBe('payable');
    expect(nextStage('on_hold', { kind: 'released', amount: 0 })).toBe('void');
    expect(nextStage('payable', { kind: 'paid' })).toBe('paid');
    expect(nextStage('on_hold', { kind: 'sale_closed' })).toBe('void');
    expect(nextStage('payable', { kind: 'sale_closed' })).toBe('payable');
    expect(nextStage('paid', { kind: 'rejected' })).toBe('paid');
    expect(nextStage('void', { kind: 'reopened' })).toBe('review');
    expect(nextStage('tracked', { kind: 'paid' })).toBe('tracked');
  });

  it('releases after the partner hold or the guest release days', () => {
    expect(releaseAtFor(0, 'partner', PROGRAMME_DEFAULTS)).toBe(14 * 86_400_000);
    expect(releaseAtFor(0, 'guest', PROGRAMME_DEFAULTS)).toBe(7 * 86_400_000);
  });
});

describe('claims', () => {
  const link: Claim = { kind: 'partner', origin: 'link', affiliateId: 'a', eligible: true };
  const coupon: Claim = { kind: 'partner', origin: 'coupon', affiliateId: 'b', eligible: true };
  const typed: Claim = { kind: 'invite', via: 'typed', eligible: true };
  const invite: Claim = { kind: 'invite', via: 'link', eligible: true };

  it('classes codes, partner links and invite links', () => {
    expect([link, coupon, typed, invite].map(claimantClass)).toEqual(['partner', 'code', 'code', 'invite']);
  });

  it('lets a code beat a link by default and follows the order setting', () => {
    expect(pickWinner([link, coupon], ['code', 'partner', 'invite'])).toBe(coupon);
    expect(pickWinner([link, coupon], ['partner', 'code', 'invite'])).toBe(link);
    expect(pickWinner([invite, link], ['code', 'partner', 'invite'])).toBe(link);
    expect(pickWinner([typed, link], ['code', 'partner', 'invite'])).toBe(typed);
    expect(pickWinner([{ ...coupon, eligible: false }, link], ['code', 'partner', 'invite'])).toBe(link);
    expect(pickWinner([], ['code', 'partner', 'invite'])).toBeNull();
    expect(claimantCount([link, coupon, invite])).toBe(3);
    expect(claimantCount([link, { ...link }, { ...coupon, eligible: false }])).toBe(1);
  });
});

describe('guest rewards', () => {
  it('caps rewards per resort year and adds the milestone bonus at the third friend', () => {
    expect(guestEarn({ expected: 50_000, rewardedThisYear: 9, rewardedEver: 9 }, PROGRAMME_DEFAULTS)).toEqual({ amount: 50_000 });
    expect(guestEarn({ expected: 50_000, rewardedThisYear: 10, rewardedEver: 10 }, PROGRAMME_DEFAULTS)).toEqual({ amount: 0, note: 'cap_reached' });
    expect(guestEarn({ expected: 50_000, rewardedThisYear: 2, rewardedEver: 2 }, PROGRAMME_DEFAULTS)).toEqual({ amount: 50_000, milestone: { friends: 3, bonus: 100_000 } });
    expect(guestEarn({ expected: 0, rewardedThisYear: 0, rewardedEver: 0 }, PROGRAMME_DEFAULTS)).toEqual({ amount: 0 });
  });

  it('uses the resort calendar year', () => {
    // 31 Dec 2026 20:00 UTC is 1 Jan 2027 03:00 in the resort.
    const { from, to } = resortYear(Date.parse('2026-12-31T20:00:00Z'));
    expect(new Date(from).toISOString()).toBe('2026-12-31T17:00:00.000Z');
    expect(new Date(to).toISOString()).toBe('2027-12-31T17:00:00.000Z');
  });
});
