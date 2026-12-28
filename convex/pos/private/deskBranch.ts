import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { orderSellingBranch } from '../../shared/branchTypes';
import { refuse } from '../../shared/refuse';
import { coversBranch, creditBranchId } from './creditSpend';

/** The branch this bill sells at, if this person works there: its own, else the screen's, else the default one. */
export async function sellingBranch(ctx: MutationCtx, actor: StaffActor, order: Pick<Doc<'orders'>, 'stockBranchId' | 'creditBranchId'>, preferred?: Id<'branches'>) {
  const pinned = orderSellingBranch(order);
  if (preferred && pinned && pinned !== preferred) refuse('BRANCH_CHANGED', 'This order sells at another branch. Review it again.');
  const id = await creditBranchId(ctx, order, preferred);
  const branch = id ? await ctx.db.get(id) : null;
  if (!branch || branch.state !== 'active' || !coversBranch(actor, branch._id)) refuse('BRANCH_FORBIDDEN', "You don't have access to this branch.");
  return branch;
}
