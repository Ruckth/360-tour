import { netOf, type MethodMoney } from './moneyByMethod';

/** The most a drawer count takes in one day: far above what anybody corrects. */
export const COUNTS_A_DAY = 30;
export const COUNT_NOTE_MAX = 500;
/** How long after midnight a cashier still counts the evening before: until 06:00. From then on it is a manager's. */
export const COUNT_LATE_MS = 6 * 3_600_000;

/** What should be in the drawer: the change it began with, and the cash that came in with what was given back taken off. */
export const expectedCash = ({ float, methods }: { float: number; methods: readonly MethodMoney[] }) => float + netOf(methods.find(sum => sum.method === 'cash'));

/** What payments, refunds and corrections recorded after a count changed: by way of paying, how much more (or less) came in and went back. */
export function changedSince<Method extends string>(then: readonly MethodMoney<Method>[], now: readonly MethodMoney<Method>[]): MethodMoney<Method>[] {
  const none = { in: 0, out: 0 };
  return [...new Set([...then, ...now].map(sum => sum.method))].flatMap(method => {
    const was = then.find(sum => sum.method === method) ?? none, is = now.find(sum => sum.method === method) ?? none;
    const change = { method, in: is.in - was.in, out: is.out - was.out };
    return change.in || change.out ? [change] : [];
  });
}
