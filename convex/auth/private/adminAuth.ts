import type { ActionCtx, MutationCtx, QueryCtx } from '../../_generated/server';
import { requireStaff, type StaffAccess, type StaffCapability } from './staffAccess';
import { refuse } from '../../shared/refuse';

/** Which right a desk endpoint takes: this one, or any one of these. */
export type DeskRight = StaffCapability | readonly StaffCapability[];

/** Desk/operations access; marketing keeps its own permission checks. */
export async function requireOperationsContext(ctx: QueryCtx | MutationCtx | ActionCtx, right: DeskRight = 'operations') {
 const access = await requireStaff(ctx, right);
 // Preserve the original actor spelling for existing owner audit trails.
 const identity = await ctx.auth.getUserIdentity();
 return { admin: { email: identity?.email ?? access.email }, operationsAccess: access };
}

/** For a command that takes a second right beside its builder's own. */
export function alsoNeeds(staff: Pick<StaffAccess, 'capabilities'>, right: StaffCapability) {
 if (!staff.capabilities[right]) refuse('not_authorized', 'Not authorized');
}

/** For the part of a desk command that gives money back, lowers a price or changes recorded money: the person's own "Approve refunds and discounts". */
export function requireApproval(staff: Pick<StaffAccess, 'capabilities'>, message = 'Refunds and special prices need someone who approves them. Ask a manager.') {
 if (!staff.capabilities.approve) refuse('not_authorized', message);
}

export async function requireAdmin(ctx: QueryCtx | MutationCtx | ActionCtx): Promise<{ email: string }> {
 return (await requireOperationsContext(ctx)).admin;
}

export async function requireOwner(ctx: QueryCtx | MutationCtx | ActionCtx): Promise<{ email: string }> {
 return await requireStaff(ctx, 'manageTeam');
}
