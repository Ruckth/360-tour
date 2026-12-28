import { expect, it } from 'vitest';
import { voucherUse } from './vouchers';

const voucher = (voucherId: string, paid: number, goodwill = 0) => ({ voucherId, paid, goodwill });

it('asks each voucher only for what the ones before it left, goodwill included', () => {
  expect(voucherUse([voucher('a', 100, 300), voucher('b', 1_000)], 500, 500)).toEqual([voucher('a', 100, 300), voucher('b', 100)]);
  // Goodwill is a discount on what may be discounted: past that, paid value pays.
  expect(voucherUse([voucher('a', 100, 300), voucher('b', 1_000, 300)], 500, 350)).toEqual([voucher('a', 100, 300), voucher('b', 50, 50)]);
  expect(voucherUse([voucher('a', 500), voucher('b', 1_000)], 500, 500)).toEqual([voucher('a', 500)]);
});
