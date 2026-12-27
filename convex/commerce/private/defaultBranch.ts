import type { QueryCtx } from '../../_generated/server';
import { PRIMARY_BRANCH, readBranchByKey } from '../../branches/model';
import { readBudget } from '../../lib/readBudget';

export async function readDefaultBranch(ctx: QueryCtx) {
  const budget = readBudget(ctx);
  budget.range();
  budget.assert();
  const branch = await readBranchByKey(ctx, PRIMARY_BRANCH.key);
  if (branch) budget.document(branch);
  budget.assert();
  return branch;
}
