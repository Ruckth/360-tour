import type { Doc } from '../_generated/dataModel';
import { roundMoney } from './orderMath';
import { visitCost } from './serviceAddOns';

/** Money on a visit, net of refunds: what it still owes, or the deposit due while its price is a range. */
export function appointmentMoney(a: Doc<'appointments'>) {
  const gross = a.amountPaid ?? 0;
  const refunded = a.amountRefunded ?? 0;
  const net = roundMoney(gross - refunded);
  const closed = a.status === 'cancelled' || a.status === 'no_show' || a.paymentStatus === 'refunded';
  if (a.rangeOffer) {
    if (!a.rangeFinal) {
      return {
        gross,
        refunded,
        net,
        // Unknown final price stays out of collectible balances until finalized.
        owed: 0,
        depositDue: !closed && !a.coverage && gross === 0 ? a.rangeOffer.dueNow : 0,
        surplus: 0,
        pendingFinalPrice: !closed && !a.coverage,
      };
    }
    const owed = closed || a.paymentStatus === 'paid' ? 0 : Math.max(0, roundMoney(a.price - net));
    const surplus = closed ? 0 : Math.max(0, roundMoney(net - a.price));
    return { gross, refunded, net, owed, depositDue: 0, surplus, pendingFinalPrice: false };
  }
  return {
    gross,
    refunded,
    net,
    owed: a.paymentStatus === 'unpaid' && a.status !== 'cancelled' && a.status !== 'no_show' ? visitCost(a) : 0,
    depositDue: 0,
    surplus: 0,
    pendingFinalPrice: false,
  };
}

/** The most a no-show or late cancellation fee can be: the deposit kept counts towards it. `most` is null for a visit without a price. */
export function feeCap(a: Pick<Doc<'appointments'>, 'price' | 'paymentStatus' | 'addOns' | 'addOnsPaid' | 'addOnsBilled'> & { amountPaid?: number; amountRefunded?: number }) {
  const deposit = Math.max(0, roundMoney((a.amountPaid ?? 0) - (a.amountRefunded ?? 0)));
  return { deposit, most: a.price > 0 ? Math.max(0, roundMoney(visitCost(a) - deposit)) : null };
}
