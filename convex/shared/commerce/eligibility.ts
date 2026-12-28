import type { LineKind } from '../orderMath';
import { isCouponEligibleLine } from '../posCoupons';

export type CommerceLine = {
  kind: LineKind | 'product' | 'package' | 'voucher';
  fee?: unknown;
  covered?: boolean;
  /** Session coverage stored on a Checkout order line. */
  coverage?: object | null;
  issuesVoucher?: boolean;
  roomCharge?: boolean;
};

export function commerceLineEligibility(line: CommerceLine) {
  const { kind } = line;
  return {
    coupon: !line.covered && (kind === 'service' || kind === 'appointment') && isCouponEligibleLine({ kind, fee: line.fee }),
    staffDiscount: !line.covered && kind !== 'booking' && kind !== 'voucher',
    voucherSpend: !line.covered && !blocksVoucherSpend(line),
  };
}

export function blocksVoucherSpend(line: CommerceLine) {
  return line.kind === 'booking' || line.kind === 'room' || line.kind === 'stay_addon' || line.kind === 'voucher'
    || !!line.roomCharge || !!line.issuesVoucher;
}

/** Whether a bill charges a stay itself: such a bill takes no package and no session. */
export const stayRowsBlock = (lines: readonly Pick<CommerceLine, 'kind'>[]) => lines.some(line => line.kind === 'booking' || line.kind === 'room');

/** Applies to either voucher bucket, even if the forbidden row itself has nothing due. */
export function canSpendVoucher(lines: readonly CommerceLine[], bookingId?: string | null): boolean {
  return !bookingId && !lines.some(blocksVoucherSpend) && lines.some((line) => !line.covered && !line.coverage);
}
