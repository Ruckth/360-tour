import { describe, expect, it } from 'vitest';
import { reasonText, type ChaseItem } from '@/components/admin/customers/customer-chase';

const balance = (count: number) => ({ kind: 'balance', reason: 'Checkout balance', amount: 850000, date: null, count }) as unknown as ChaseItem;

describe('To chase on the visit page', () => {
  it('lists the balance to follow up and leaves its amount to "To pay"', () => {
    expect(reasonText(balance(1), { amount: false })).toBe('Checkout balance');
    expect(reasonText(balance(2), { amount: false })).toBe('Checkout balance, 2 bills');
    expect(reasonText(balance(2))).toBe('Checkout balance · ฿8,500 across 2 bills');
  });
});
