import { ConvexError } from 'convex/values';
import type { QueryCtx } from '../../_generated/server';
import { readBudget } from '../../lib/readBudget';

/**
 * The stock module's refusal and budgeted read, apart from the ledger so modules the ledger calls (valuation) can use
 * them without an import cycle. `stockLedger` re-exports both.
 */
export function stockError(code: string, message: string, data: Record<string, string | number> = {}): never {
  throw new ConvexError({ ...data, code, message });
}

/** One index range or get within the invocation's read budget; its documents count too. */
export async function stockRead<T>(ctx: Pick<QueryCtx, 'db'>, read: () => Promise<T>) {
  const budget = readBudget(ctx);
  budget.range();
  budget.assert();
  const result = await read();
  if (Array.isArray(result)) {
    for (const row of result) budget.document(row);
  } else if (result !== null && result !== undefined) {
    budget.document(result);
  }
  budget.assert();
  return result;
}
