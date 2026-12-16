import type { LineKind } from '../orderMath';

/**
 * A row someone sells, so it records a seller (`orderLines.sellerId`): products, packages, gift
 * vouchers and credit top-ups, stay add-ons, and memberships (an `extra` row with a plan). Services
 * keep their therapist; rooms, bookings, appointments, fees, deposits and plain extras have no seller.
 */
export function isSellerLine(line: { kind: LineKind; membershipPlanId?: unknown }) {
  if (line.kind === 'extra') return line.membershipPlanId !== undefined;
  return line.kind === 'product' || line.kind === 'package' || line.kind === 'voucher' || line.kind === 'stay_addon';
}
