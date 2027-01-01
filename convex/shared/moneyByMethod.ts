/**
 * What came in by each way of paying, with what was given back taken off. One rule for Today, the end-of-day count and
 * Reports: they hand it the same stored movements (`reportSales.moves`), so they can't say different things.
 *
 * Counted once: a stay paid on a bill is on both, and the bill takes its part off again under `order`. What is spent of a
 * voucher, package or credit moves no money, so it is in no movement here; it counted when it was sold.
 */
type MoneyMove<Method extends string = string> = { kind: 'payment' | 'refund'; method: Method; amount: number };
export type MethodMoney<Method extends string = string> = { method: Method; in: number; out: number };

export function moneyByMethod<Method extends string>(moves: Iterable<MoneyMove<Method>>): MethodMoney<Method>[] {
  const sums = new Map<Method, MethodMoney<Method>>();
  for (const { kind, method, amount } of moves) {
    const sum = sums.get(method) ?? { method, in: 0, out: 0 };
    if (kind === 'payment') sum.in += amount;
    else sum.out += amount;
    sums.set(method, sum);
  }
  return [...sums.values()].filter(sum => sum.in || sum.out);
}

/** A report's days by method, as movements again. */
export const tenderMoves = (days: readonly { method: string; moneyIn: number; moneyOut: number }[]) => days.flatMap(({ method, moneyIn, moneyOut }): MoneyMove[] => [
  { kind: 'payment', method, amount: moneyIn }, { kind: 'refund', method, amount: moneyOut },
]);

/** What a drawer, bank account or card machine should have of it. */
export const netOf = (sum: Pick<MethodMoney, 'in' | 'out'> | undefined) => sum ? sum.in - sum.out : 0;
