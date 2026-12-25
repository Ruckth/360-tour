import type { PaginationOptions } from 'convex/server';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { PRIMARY_BRANCH, readBranchByKey } from '../../branches/model';
import { staffCapabilities } from '../../shared/staffTypes';

export function eligibleChatAssignee(
  grant: Doc<'staffGrants'> | null,
  branchId: Id<'branches'> | null,
) {
  return (
    !!grant?.tokenIdentifier &&
    staffCapabilities(grant.role, grant.customerAccess).chats &&
    (grant.role === 'owner' ||
      (grant.role === 'manager' &&
        !!branchId &&
        grant.branchIds.includes(branchId)))
  );
}

export async function listChatAssignees(
  ctx: QueryCtx,
  options: PaginationOptions,
) {
  const [branch, result] = await Promise.all([
    readBranchByKey(ctx, PRIMARY_BRANCH.key),
    ctx.db
      .query('staffGrants')
      .withIndex('by_email')
      .paginate({ ...options, numItems: Math.min(50, options.numItems) }),
  ]);
  const branchId = branch && branch.state !== 'archived' ? branch._id : null;
  return {
    ...result,
    page: result.page
      .filter((grant) => eligibleChatAssignee(grant, branchId))
      .map((grant) => ({
        email: grant.email,
        name: grant.displayName?.trim() || null,
      })),
  };
}
