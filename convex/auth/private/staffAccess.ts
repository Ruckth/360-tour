import type { UserIdentity } from 'convex/server';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { ActionCtx, MutationCtx, QueryCtx } from '../../_generated/server';
import { listAssignedBranches, PRIMARY_BRANCH, readBranchByKey } from '../../branches/model';
import { STAFF_INVITATION_TTL_MS, staffCapabilities, type StaffRole } from '../../shared/staffTypes';
import { customerPermissionsFor, listInForce, readAccess, withoutTill, type CustomerPermission } from '../../shared/customerPermissions';
import { refuse } from '../../shared/refuse';
import { flags } from '../../lib/env';

export { staffCapabilities, type StaffRole } from '../../shared/staffTypes';

export type StaffCapability = keyof ReturnType<typeof staffCapabilities>;

type PendingStaffInvitation = {
  branchIds: Id<'branches'>[];
  branches: { id: Id<'branches'>; name: string }[];
} & ({ role: 'owner'; expiresAt: null } | { role: 'manager' | 'cashier'; expiresAt: number; /** A list without the till. */ visitTeam?: true });

export type StaffAccess = {
  email: string | null; tokenIdentifier: string | null; role: StaffRole;
  capabilities: ReturnType<typeof staffCapabilities>;
  branchIds: Id<'branches'>[];
  companyScope: boolean;
  /** Whether they work at the resort's own branch, when the read of their branches already told (worksAtResort). */
  atResort?: boolean;
  pendingInvitation: PendingStaffInvitation | null;
  /** They were invited, and the invitation ran out before they signed in. */
  invitationExpired?: true;
  /** The person's customer page list, only when their grant has one. Read it through customerPermissionsFor. */
  customerAccess?: CustomerPermission[];
  /** An owner chose "No till": their own work, whether or not the visit page is on. */
  noTill?: true;
};

export type StaffActor = StaffAccess & { email: string; tokenIdentifier: string; grantId?: Id<'staffGrants'> };

export function staffInvitationExpiry(grant: Doc<'staffGrants'>) {
  return grant.tokenIdentifier || grant.role === 'owner' ? null : grant.inviteExpiresAt ?? grant.createdAt + STAFF_INVITATION_TTL_MS;
}

export function validStaffEmail(raw: string) {
  const email = raw.trim().toLowerCase();
  // Plain characters only: a letter that just looks like ours would name another address.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[!-~]+$/.test(email) || email.length > 254) refuse('team_email', 'Enter a valid email');
  return email;
}

export function findStaffGrantByEmail(ctx: Pick<QueryCtx, 'db'>, email: string) {
  return ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', email)).unique();
}

/** Attribution only. Ignore an unclaimed invitation if a bound grant also exists. */
export async function staffTokenForEmail(ctx: QueryCtx, email: string) {
  const grants = await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', email)).take(2);
  return grants.find(grant => grant.tokenIdentifier)?.tokenIdentifier;
}

export async function staffEmailForToken(ctx: QueryCtx, tokenIdentifier: string) {
  const grant = await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).first();
  return grant?.email ?? null;
}

/** The name a staff member goes by, for shared history views that must not show emails; null when unknown. */
export async function staffDisplayNameForToken(ctx: QueryCtx, tokenIdentifier: string) {
  const grant = await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).first();
  return grant?.displayName?.trim() || null;
}

type StaffIdentity = Pick<UserIdentity, 'email' | 'emailVerified' | 'tokenIdentifier'>;

export function boundStaffGrant(ctx: QueryCtx, identity: StaffIdentity | null) {
  if (identity?.emailVerified !== true || !identity.email?.trim()) return null;
  return ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique();
}

export async function pendingStaffInvitation(ctx: QueryCtx, grant: Doc<'staffGrants'>): Promise<StaffAccess['pendingInvitation']> {
  if (grant.tokenIdentifier) return null;
  if (grant.role === 'owner') return { role: 'owner', expiresAt: null, branchIds: [], branches: [] };
  const expiresAt = staffInvitationExpiry(grant);
  if (expiresAt === null || expiresAt <= Date.now()) return null;
  const branches = await listAssignedBranches(ctx, grant.branchIds);
  if (!branches.length) return null;
  return {
    role: grant.role, expiresAt,
    branchIds: branches.map(branch => branch._id),
    branches: branches.map(({ _id: id, name }) => ({ id, name })),
    ...(withoutTill(grant.role, grant.customerAccess) ? { visitTeam: true as const } : {}),
  };
}

async function pendingOwnerInvitationForEmail(ctx: QueryCtx, email: string): Promise<StaffAccess['pendingInvitation']> {
  const invite = await findStaffGrantByEmail(ctx, email);
  return invite?.role === 'owner' ? await pendingStaffInvitation(ctx, invite) : null;
}

/**
 * The one place a grant becomes capabilities. "No till" closes the till always; a customer page list
 * without `money` does so while the visit page is on (listInForce).
 */
function grantAccess(grant: Pick<Doc<'staffGrants'>, 'role' | 'customerAccess'>, role: StaffRole): Pick<StaffAccess, 'capabilities' | 'customerAccess' | 'noTill'> {
  const list = listInForce(grant.role, grant.customerAccess, flags.customerVisit()), { desk } = readAccess(role, grant.customerAccess);
  const { customerVisit, ...areas } = staffCapabilities(role, list, desk);
  return {
    capabilities: { ...areas, ...(customerVisit && flags.customerVisit() ? { customerVisit } : {}) },
    ...(list ? { customerAccess: list } : {}), ...(desk.noTill ? { noTill: true } : {}),
  };
}

/** What a stored grant's own list says, whatever the visit page's switch: Marketing's sums stay closed to a list without `money`. */
export const staffLimits = (grant: Pick<Doc<'staffGrants'>, 'role' | 'customerAccess'>) => ({ role: grant.role, customerAccess: readAccess(grant.role, grant.customerAccess).list });

/** What a stored grant opens now, for a rule about someone else than the one asking. */
export const grantCapabilities = (grant: Pick<Doc<'staffGrants'>, 'role' | 'customerAccess'>) => grantAccess(grant, grant.role).capabilities;

/** Of branches someone may use: archived ones are not among them. */
const isResort = (branch: Doc<'branches'>) => branch.key === PRIMARY_BRANCH.key;

type AccessResolution = { access: StaffAccess; branches: Doc<'branches'>[]; accessReads: number; grantId?: Id<'staffGrants'>; displayName?: string | null; limits?: ReturnType<typeof staffLimits> };

export async function resolveStaffAccess(ctx: QueryCtx, identity: StaffIdentity | null, scope?: 'selectedBranch'): Promise<AccessResolution> {
  const email = identity?.email?.trim().toLowerCase() || null;
  const tokenIdentifier = identity?.tokenIdentifier ?? null;
  const denied: AccessResolution = {
    access: { email, tokenIdentifier, role: null, capabilities: staffCapabilities(null), branchIds: [], companyScope: false, pendingInvitation: null },
    branches: [], accessReads: 0,
  };
  if (identity?.emailVerified !== true || !email) return denied;

  const grant = await boundStaffGrant(ctx, identity);
  if (!grant) {
    const invite = await findStaffGrantByEmail(ctx, email);
    const expired = invite && !invite.tokenIdentifier && (staffInvitationExpiry(invite) ?? Infinity) <= Date.now();
    return { ...denied, access: { ...denied.access, pendingInvitation: invite && await pendingStaffInvitation(ctx, invite), ...(expired ? { invitationExpired: true as const } : {}) }, accessReads: 2 };
  }

  const companyScope = grant.role === 'owner';
  // Selected-branch registrations must authorize the target branch in the handler.
  // Keep the grant's raw membership IDs and let that check validate the single branch.
  if (scope === 'selectedBranch') {
    const role = companyScope || grant.branchIds.length ? grant.role : null;
    return {
      access: { ...denied.access, role, companyScope, branchIds: grant.branchIds, ...grantAccess(grant, role) },
      branches: [],
      accessReads: 1,
      grantId: grant._id, displayName: grant.displayName,
    };
  }
  const checkPendingOwner = !companyScope && grant.email !== email;
  const [branches, pendingInvitation] = await Promise.all([
    companyScope ? Promise.resolve([]) : listAssignedBranches(ctx, grant.branchIds),
    checkPendingOwner ? pendingOwnerInvitationForEmail(ctx, email) : Promise.resolve(null),
  ]);
  const accessReads = 1 + (companyScope ? 0 : grant.branchIds.length) + (checkPendingOwner ? 1 : 0);
  if (!companyScope && !branches.length) {
    return { ...denied, access: { ...denied.access, pendingInvitation }, accessReads };
  }
  return {
    access: {
      ...denied.access, role: grant.role, ...grantAccess(grant, grant.role), companyScope,
      branchIds: branches.map(branch => branch._id), atResort: companyScope || branches.some(isResort), pendingInvitation,
    },
    branches,
    accessReads,
    grantId: grant._id, displayName: grant.displayName, limits: staffLimits(grant),
  };
}

export async function accessForIdentity(ctx: QueryCtx, identity: StaffIdentity | null): Promise<StaffAccess> {
  return (await resolveStaffAccess(ctx, identity)).access;
}

export async function staffAccess(ctx: QueryCtx | MutationCtx | ActionCtx): Promise<StaffAccess> {
  if (!('db' in ctx)) return await ctx.runQuery(internal.auth.staffAccess.currentInternal, {});
  return await accessForIdentity(ctx, await ctx.auth.getUserIdentity());
}

/** With the desk capability, company scope grants access. Branch-scoped staff need membership in the primary branch while it is unarchived. */
export async function canAccessResortDesk(ctx: QueryCtx & { operationsAccess?: StaffAccess }, capability: 'chats' | 'bookings') {
  const actor = ctx.operationsAccess ?? await staffAccess(ctx);
  if (!actor.capabilities[capability]) return false;
  return await worksAtResort(ctx, actor);
}

/** Stays and appointments carry no branch: they belong to the primary branch. Company scope, or membership in it while it is unarchived. */
export async function worksAtResort(ctx: QueryCtx, actor: Pick<StaffAccess, 'companyScope' | 'branchIds' | 'atResort'>) {
  if (actor.companyScope) return true;
  if (actor.atResort !== undefined) return actor.atResort;
  const branch = await readBranchByKey(ctx, PRIMARY_BRANCH.key);
  return !!branch && branch.state !== 'archived' && actor.branchIds.includes(branch._id);
}

/**
 * Villa registers are accessible to owners, explicitly assigned resort managers, and people whose own
 * list has `ids`, at the resort branch and only for the villas chosen for them.
 */
export async function canAccessGuestRegistration(ctx: QueryCtx, actor: StaffActor, propertyId: Id<'properties'>) {
  const listed = actor.customerAccess && customerPermissionsFor(actor.role, actor.customerAccess).includes('ids');
  if (listed === false || !(listed && flags.customerVisit()) && !actor.capabilities.guestRegistration) return false;
  if (actor.companyScope) return true;
  if (!actor.grantId || !await worksAtResort(ctx, actor)) return false;
  const grant = await ctx.db.get(actor.grantId);
  return grant?.registrationPropertyIds?.includes(propertyId) === true;
}

/**
 * The live actor behind a stored token identifier, for server work done on a signed-in person's behalf
 * after their request ended (a scheduled Ask AI turn). Null once the grant is gone or no longer bound,
 * so revoked access stops that work too.
 */
export async function staffActorForToken(ctx: QueryCtx, tokenIdentifier: string): Promise<StaffActor | null> {
  const grant = await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique();
  if (!grant) return null;
  const { access, grantId } = await resolveStaffAccess(ctx, { tokenIdentifier, email: grant.email, emailVerified: true });
  if (!access.role || !access.email || !access.tokenIdentifier) return null;
  return { ...access, email: access.email, tokenIdentifier: access.tokenIdentifier, ...(grantId ? { grantId } : {}) };
}

/**
 * What a stored grant opens, as if that person asked now: for the owner's "See the page as". Reads only:
 * never let anyone act as this. Null once the grant is gone or has no branch left.
 */
export async function actorOfGrant(ctx: QueryCtx, grantId: Id<'staffGrants'>): Promise<{ actor: StaffActor; name: string | null } | null> {
  const grant = await ctx.db.get(grantId);
  if (!grant) return null;
  const companyScope = grant.role === 'owner';
  const branches = companyScope ? [] : await listAssignedBranches(ctx, grant.branchIds);
  if (!companyScope && !branches.length) return null;
  return {
    actor: {
      email: grant.email, tokenIdentifier: grant.tokenIdentifier ?? '', role: grant.role, ...grantAccess(grant, grant.role),
      companyScope, branchIds: branches.map(branch => branch._id), atResort: companyScope || branches.some(isResort), pendingInvitation: null, grantId,
    },
    name: grant.displayName ?? null,
  };
}

/** The signed-in person, when they have this right, or one of these. */
export async function requireStaff(ctx: QueryCtx | MutationCtx | ActionCtx, capability: StaffCapability | readonly StaffCapability[], scope?: 'selectedBranch'): Promise<StaffActor & { accessReads: number }> {
  const { access, accessReads, grantId } = 'db' in ctx
    ? await resolveStaffAccess(ctx, await ctx.auth.getUserIdentity(), scope)
    : { access: await staffAccess(ctx), accessReads: 0, grantId: undefined };
  if (!access.email || !access.tokenIdentifier) refuse('not_authenticated', 'Not authenticated');
  if (![capability].flat().some(key => access.capabilities[key])) refuse('not_authorized', 'Not authorized');
  return { ...access, email: access.email, tokenIdentifier: access.tokenIdentifier, accessReads: 'db' in ctx ? accessReads : 0, ...(grantId ? { grantId } : {}) };
}
