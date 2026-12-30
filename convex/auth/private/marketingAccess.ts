import type { UserIdentity } from 'convex/server';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { MARKETING_INVITATION_TTL_MS } from '../../shared/marketingPolicy';
import { marketingCapabilities, marketingLimits, type MarketingPermission, type MarketingRole } from '../../shared/marketingAccess';
import { boundStaffGrant, staffLimits, type StaffActor } from './staffAccess';
import { refuse } from '../../shared/refuse';
import { appendRecordHistory } from '../../audit/model';

export async function marketingAccess(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity();
  const grant = await boundStaffGrant(ctx, identity);
  return marketingAccessForIdentity(ctx, identity, grant && staffLimits(grant));
}

export async function requireMarketingPermission(ctx: QueryCtx | MutationCtx, permission: MarketingPermission) {
  const access = await marketingAccess(ctx);
  if (!access.email) refuse('not_authenticated', 'Not authenticated');
  if (!access.capabilities[permission]) refuse('not_authorized', 'Not authorized');
  return { ...access, email: access.email };
}

/**
 * A staff member's Marketing access from their staff record, not the request's identity: what an Ask AI card checks,
 * since its dry run may run in the AI's turn, which has no signed-in identity. The same roles as
 * marketingAccessForIdentity: an owner is admin, anyone else has their bound Marketing grant's role.
 */
export async function marketingAccessForStaff(ctx: Pick<QueryCtx, 'db'>, staff: Pick<StaffActor, 'email' | 'tokenIdentifier' | 'role' | 'customerAccess'>) {
  if (staff.role === 'owner') return { email: staff.email, role: 'admin' as const, capabilities: marketingCapabilities('admin') };
  const grant = await ctx.db.query('marketingGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', staff.tokenIdentifier)).unique();
  const role = grant?.role ?? null;
  return withinLimits({ email: staff.email, role }, staff);
}

/** The capabilities of a Marketing role, less what the person's own staff list closes. */
function withinLimits<T extends { role: MarketingRole | null }>(access: T, staff: Parameters<typeof marketingLimits>[0]) {
  const limits = marketingLimits(staff);
  return { ...access, capabilities: marketingCapabilities(access.role, limits), ...(limits.personal ? {} : { personal: false as const }) };
}

/** An email can label both an owner record and a grant already bound to another account. */
export function isSeparateMarketingAccount(owner: Doc<"staffGrants">, grant: Doc<"marketingGrants"> | null) {
  return Boolean(grant?.tokenIdentifier && grant.tokenIdentifier !== owner.tokenIdentifier);
}

export function marketingInvitationExpiry(grant: Doc<"marketingGrants">) {
  return grant.tokenIdentifier ? null : grant.inviteExpiresAt ?? grant.createdAt + MARKETING_INVITATION_TTL_MS;
}

export function marketingInvitationExpired(grant: Doc<"marketingGrants">, now = Date.now()) {
  const expiresAt = marketingInvitationExpiry(grant);
  return expiresAt !== null && expiresAt <= now;
}

export async function marketingAccessForIdentity(ctx: QueryCtx | MutationCtx, identity: UserIdentity | null, staff: Pick<StaffActor, 'role' | 'customerAccess'> | null) {
  const email = identity?.email?.trim().toLowerCase() ?? null;
  // Same policy as staff access: an email without explicit verification grants no marketing authority.
  if (identity?.emailVerified !== true)
    return { email, role: null, capabilities: marketingCapabilities(null), pendingInvitation: null, invitationExpired: false };
  if (staff?.role === 'owner')
    return {
      email: identity.email!,
      role: "admin" as const,
      capabilities: marketingCapabilities("admin"),
      pendingInvitation: null, invitationExpired: false,
    };
  const grant = identity
    ? await ctx.db
        .query("marketingGrants")
        .withIndex("by_tokenIdentifier", (q) =>
          q.eq("tokenIdentifier", identity.tokenIdentifier),
        )
        .unique()
    : null;
  const invite =
    email && !grant
      ? await ctx.db
          .query("marketingGrants")
          .withIndex("by_email", (q) => q.eq("email", email))
          .unique()
      : null;
  const expiresAt = invite && marketingInvitationExpiry(invite);
  const role = grant?.role ?? null;
  return {
    ...withinLimits({ email, role }, staff),
    pendingInvitation:
      invite && expiresAt !== null && expiresAt > Date.now()
        ? { role: invite.role, expiresAt } : null,
    invitationExpired: Boolean(invite && !invite.tokenIdentifier && expiresAt !== null && expiresAt <= Date.now()),
  };
}

/** Claiming company ownership replaces this identity's narrower Marketing access. */
export async function retireOwnerMarketingGrants(ctx: MutationCtx, email: string, tokenIdentifier: string, actor: string) {
  const [bound, byEmail] = await Promise.all([
    ctx.db.query('marketingGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique(),
    ctx.db.query('marketingGrants').withIndex('by_email', q => q.eq('email', email)).unique(),
  ]);
  // A reassigned email can still label another account's bound grant.
  for (const grant of [bound, byEmail && !byEmail.tokenIdentifier ? byEmail : null]) {
    if (!grant) continue;
    await appendRecordHistory(ctx, {
      entityType: 'marketingGrant', entityId: grant._id, actor, kind: 'retired',
      reason: 'Superseded by company ownership', before: { email: grant.email, role: grant.role },
    });
    await ctx.db.delete(grant._id);
  }
}
