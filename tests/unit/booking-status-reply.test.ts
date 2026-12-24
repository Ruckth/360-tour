import { describe, expect, it } from 'vitest';
import { hasUnverifiedOfferClaim, rememberDirectOffer } from '../../convex/shared/chatCouponCopy';
import { bookingStatusReply } from '../../convex/shared/conciergeCopy';

const stay = { reference: 'AB12', property: 'Pool Villa', checkIn: '2027-01-10', checkOut: '2027-01-12', status: 'confirmed', currency: 'THB' };
const reply = (row: Record<string, unknown>, message = 'my booking') => bookingStatusReply({ bookings: [{ ...stay, ...row }], services: [] }, message);

describe('the bookings reply says what is paid and still owed', () => {
  it('shows both for a part-paid stay, in the guest language', () => {
    expect(reply({ total: 9_000, amountPaid: 3_000, amountOwed: 6_000 })).toContain('฿9,000 · paid: ฿3,000 · still to pay: ฿6,000');
    expect(reply({ total: 9_000, amountPaid: 3_000, amountOwed: 6_000 }, 'ขอดูการจองครับ')).toContain('ชำระแล้ว: ฿3,000 · ยอดค้างชำระ: ฿6,000');
    expect(reply({ total: 9_000, amountPaid: 3_000, amountOwed: 6_000 }, '예약 내역 보여 주세요')).toContain('결제 금액: ฿3,000 · 남은 금액: ฿6,000');
  });
  it('says nothing about amounts that are zero', () => {
    const paid = reply({ total: 9_000, amountPaid: 9_000, amountOwed: 0 });
    expect(paid).toContain('paid: ฿9,000');
    expect(paid).not.toContain('still to pay');
  });
  it('marks a price staff have not set yet', () => {
    expect(reply({ amountPaid: 0, amountOwed: 2_000, priceNotFinal: true })).toContain('still to pay: ฿2,000 · final price not set yet');
  });
  it('shows a refund, and never a debt on a cancelled stay', () => {
    const cancelled = reply({ status: 'cancelled', amountPaid: 0, amountRefunded: 3_000, amountOwed: 6_000, priceNotFinal: true });
    expect(cancelled).toContain('refunded: ฿3,000');
    expect(cancelled).not.toMatch(/still to pay|final price/);
  });
});

it('accepts a discount find_available_villas returned', () => {
  const evidence = { percents: new Set<number>(), savings: new Set<number>() };
  const claim = 'Pool Villa is free, with a 15% discount when you book direct.';
  expect(hasUnverifiedOfferClaim('any discount?', claim, evidence)).toBe(true);
  rememberDirectOffer('find_available_villas', { properties: [{ listedTotal: 10_000, discountPercent: 15, discountAmount: 1_500, directTotal: 8_500, nights: 2 }] }, evidence);
  expect(hasUnverifiedOfferClaim('any discount?', claim, evidence)).toBe(false);
});
