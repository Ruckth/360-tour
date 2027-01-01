import { staffAccessListPeopleResult, staffAccessMyAccessResult } from './validators';
import { ConvexError, v, type Infer } from 'convex/values';
import { authenticatedMutation, internalQuery, publicQuery, staffMutation, staffQuery } from './model';
import { listAssignedBranches, listBranchesForAccess } from '../branches/model';
import { STAFF_INVITATION_TTL_MS, staffDisplayName, staffRole } from '../shared/staffTypes';
import { cashierRules } from '../settings/model';
import { boundStaffGrant, findStaffGrantByEmail, grantCapabilities, resolveStaffAccess, staffAccess, staffInvitationExpiry } from './private/staffAccess';
import { customerPermissionsFor, deskSwitches, listCloses, readAccess, type CustomerPermission, type DeskSwitches } from '../shared/customerPermissions';
import { cashierRulesOf } from './private/customerAccess';
import { linkOnClaim, performsServices, requireResendable } from './private/visitTeam';
import { OWNER_MANAGEMENT_MESSAGE } from './private/owners';
import { refuse } from '../shared/refuse';
import { isSeparateMarketingAccount, retireOwnerMarketingGrants, marketingAccessForIdentity, marketingInvitationExpiry } from './private/marketingAccess';
import { readStockRolesByPerson, stockRolesAt } from './private/stockGrants';
import { appendRecordHistory } from '../audit/model';
import { flags } from '../lib/env';
import { saveStaffGrant } from './private/saveStaffGrant';

export const currentInternal = internalQuery({ args: {}, handler: staffAccess });

export const myAccess = publicQuery({
  returns: staffAccessMyAccessResult,
  reason: "Sign-in bootstrap returns caller capabilities or anonymous access.", args: {},
  handler: async (ctx): Promise<Infer<typeof staffAccessMyAccessResult>> => {
  const identity = await ctx.auth.getUserIdentity();
  const [{ access, branches: assigned, grantId, displayName }, rules] = await Promise.all([resolveStaffAccess(ctx, identity), cashierRules(ctx)]);
  const { email, role, pendingInvitation, companyScope } = access;
  const [currentBranches, marketing, therapist] = await Promise.all([
    companyScope ? listBranchesForAccess(ctx, access) : assigned,
    marketingAccessForIdentity(ctx, identity, role && { role, customerAccess: access.customerAccess }),
    role !== null && access.tokenIdentifier !== null && performsServices(ctx, access.tokenIdentifier),
  ]);
  // Told at sign-in, so a page can hold room for a stock read before it answers; every read still checks the role.
  // Stock is desk work: someone without the till has none of it, whatever roles they hold.
  const { branchIds: stockBranchIds, costs: stockCosts } = grantId && access.capabilities.checkout ? await stockRolesAt(ctx, grantId, companyScope ? currentBranches.map(branch => branch._id) : access.branchIds) : { branchIds: [], costs: false };
  const stock = stockBranchIds.length > 0;
  const branches = currentBranches.map(({ _id: id, key, name, slug, state }) => ({ id, key, name, slug, state }));
  const name = staffDisplayName(identity?.name);
  const customerPermissions = role && flags.customerVisit() ? customerPermissionsFor(role, access.customerAccess) : null;
  return {
    email, role, pendingInvitation, companyScope, branches, ...(grantId && name && name !== displayName ? { needsNameSync: true } : {}),
    ...(stockBranchIds.length ? { stockBranchIds } : {}),
    capabilities: { ...access.capabilities, marketing: marketing.capabilities.view, ...(marketing.capabilities.spend ? { marketingSpend: true } : {}), ...(stock ? { stock } : {}), ...(stockCosts ? { stockCosts } : {}), staffPay: flags.staffPay() && access.capabilities.manageTeam === true },
    ...(customerPermissions ? { customerSwitches: { visit: true as const, health: flags.healthRecords(), tax: flags.taxDocuments() }, customerPermissions } : {}),
    ...(customerPermissions?.length && role !== 'owner' ? { customerPages: true as const } : {}),
    ...(customerPermissions?.includes('setup') ? { customerSetup: true as const } : {}),
    ...(access.customerAccess ? { ownList: true as const } : {}), ...(access.noTill ? { noTill: true as const } : {}), ...(therapist ? { therapist: true as const } : {}),
    ...(role === null && (access.invitationExpired || marketing.invitationExpired) ? { invitationExpired: true as const } : {}),
    ...(role && flags.howToGuides() ? { howTo: true as const } : {}),
    cashierRules: cashierRulesOf(rules, access), marketingInvitation: marketing.pendingInvitation, marketingRole: marketing.role,
    ...(marketing.capabilities.view ? { marketingCapabilities: marketing.capabilities } : {}),
  };
} });

export const syncMyDisplayName = authenticatedMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const { identity } = ctx;
    const name = staffDisplayName(identity.name);
    if (!name || identity.emailVerified !== true) return null;
    const grant = await boundStaffGrant(ctx, identity);
    if (grant && grant.displayName !== name) await ctx.db.patch(grant._id, { displayName: name });
    return null;
  },
});

export const claimInvite = authenticatedMutation({ args: {}, handler: async ctx => {
  const identity = ctx.identity;
  const email = identity?.email?.trim().toLowerCase();
  if (!identity || !email) refuse('not_authenticated', 'Not authenticated');
  if (identity.emailVerified !== true) throw new ConvexError('Verify your email before claiming a staff invitation');
  const [existing, invite] = await Promise.all([boundStaffGrant(ctx, identity), findStaffGrantByEmail(ctx, email)]);
  const displayName = staffDisplayName(identity.name);
  if (existing) {
    if (existing.email === email || existing.role === 'owner') {
      if (displayName && existing.displayName !== displayName) await ctx.db.patch(existing._id, { displayName });
      return null;
    }
    if (!invite || invite.tokenIdentifier || invite.role !== 'owner') throw new ConvexError('No unclaimed invitation');
  } else if (!invite || invite.tokenIdentifier) {
    throw new ConvexError('No unclaimed invitation');
  }
  const now = Date.now();
  const expiresAt = staffInvitationExpiry(invite);
  if (expiresAt !== null && expiresAt <= now) throw new ConvexError('Invitation expired. Ask an owner to renew it.');
  if (invite.role !== 'owner' && !(await listAssignedBranches(ctx, invite.branchIds)).length) {
    throw new ConvexError('This invitation has no available branches. Ask an owner to update it.');
  }
  if (existing) {
    await ctx.db.delete(existing._id);
    await appendRecordHistory(ctx, {
      entityType: 'staffGrant', entityId: existing._id, actor: email, kind: 'retired',
      reason: 'Superseded by claimed owner grant',
      before: { email: existing.email, role: existing.role, branchIds: existing.branchIds },
      after: { replacedByGrantId: invite._id, replacedByEmail: invite.email, replacedByRole: invite.role },
    });
  }
  if (invite.role === 'owner') await retireOwnerMarketingGrants(ctx, email, identity.tokenIdentifier, email);
  const branchIds = invite.role === 'owner' ? [] : invite.branchIds;
  const staffId = await linkOnClaim(ctx, invite, identity.tokenIdentifier);
  await ctx.db.patch(invite._id, {
    tokenIdentifier: identity.tokenIdentifier,
    displayName,
    ...(invite.pendingStaffId ? { pendingStaffId: undefined } : {}),
    ...(invite.role === 'owner' ? { inviteExpiresAt: undefined, branchIds } : {}),
    revision: (invite.revision ?? 0) + 1, updatedAt: now,
  });
  await appendRecordHistory(ctx, {
    entityType: 'staffGrant', entityId: invite._id, actor: email, kind: 'claimed',
    ...(existing ? { before: { retiredGrantId: existing._id, email: existing.email, role: existing.role, branchIds: existing.branchIds } } : {}),
    after: { email: invite.email, role: invite.role, branchIds, ...(invite.customerAccess ? { customerAccess: invite.customerAccess, staffId } : {}) },
  });
  return null;
} });

/** Combined by email, with independent staff and marketing grants (never copied/merged). */
export const listPeople = staffQuery({
  capability: 'manageTeam', args: {}, returns: staffAccessListPeopleResult, handler: async ctx => {
  const staff = await ctx.db.query('staffGrants').take(501);
  const marketing = await ctx.db.query('marketingGrants').take(501);
  const stockRoles = await readStockRolesByPerson(ctx);
  if (staff.length > 500 || marketing.length > 500) throw new ConvexError('Team is too large for this view. Contact support.');
  const staffByEmail = new Map(staff.map(grant => [grant.email, grant]));
  const marketingByEmail = new Map(marketing.map(grant => [grant.email, grant]));
  const emails = new Set([...staffByEmail.keys(), ...marketingByEmail.keys()]);
  // eslint-disable-next-line convex-queries/no-clock -- whether an invitation has run out is the server's to say; `expiresAt` goes with it
  const now = Date.now();
  const status = (row: { tokenIdentifier?: string; updatedAt: number }, expiresAt: number | null) => ({
    claimed: Boolean(row.tokenIdentifier), expiresAt, expired: expiresAt !== null && expiresAt <= now, updatedAt: row.updatedAt,
  });
  const own = (grant: typeof staff[number] | undefined): { desk?: DeskSwitches; customerAccess?: CustomerPermission[]; listCloses?: 'till' | 'bookings' } => {
    if (!grant || grant.role === 'owner') return {};
    const { list, desk } = readAccess(grant.role, grant.customerAccess), closes = listCloses(grant.role, grant.customerAccess);
    return { desk: { ...desk, noTill: !grantCapabilities(grant).checkout }, ...(list ? { customerAccess: list } : {}), ...(closes ? { listCloses: closes } : {}) };
  };
  return [...emails].sort().map(email => {
    const grant = staffByEmail.get(email);
    const storedMarketing = marketingByEmail.get(email) ?? null;
    const separateMarketingAccount = grant?.role === 'owner' && isSeparateMarketingAccount(grant, storedMarketing);
    const marketingGrant = grant?.role === 'owner' && !separateMarketingAccount ? null : storedMarketing;
    return {
      ...own(grant), ...(grant && stockRoles.has(grant._id) && grantCapabilities(grant).checkout ? { stockRoles: stockRoles.get(grant._id) } : {}),
      email, role: grant?.role ?? null, branchIds: grant?.branchIds ?? [], registrationPropertyIds: grant?.registrationPropertyIds, separateMarketingAccount,
      staffGrant: grant ? { id: grant._id, revision: grant.revision ?? 0, role: grant.role, ...status(grant, staffInvitationExpiry(grant)) } : null,
      marketingGrant: marketingGrant ? {
        id: marketingGrant._id, revision: marketingGrant.revision ?? 0, role: marketingGrant.role, ...status(marketingGrant, marketingInvitationExpiry(marketingGrant)),
      } : null,
    };
  });
} });

/**
 * Invite, change a claimed role, or revoke. Updating an unclaimed invite never renews its deadline.
 * A person's own list stays as it is, unless `dropList` takes it away for the role's normal access; `desk` sets No till, Bookings and check-in, and Approve refunds and
 * discounts. Giving Checkout to someone who has, or last had, none needs `confirmTill`: without it the call is refused (`TILL_CHOICE`) and Team asks the owner.
 */
export const setGrant = staffMutation({
  capability: 'manageTeam', args: {
    email: v.string(), role: v.union(staffRole, v.null()), branchIds: v.array(v.id('branches')),
    registrationPropertyIds: v.optional(v.array(v.id('properties'))),
    expectedGrant: v.union(v.null(), v.object({ id: v.id('staffGrants'), revision: v.number() })),
    desk: v.optional(deskSwitches), dropList: v.optional(v.boolean()), confirmTill: v.optional(v.boolean()),
  },
  returns: v.union(v.id('staffGrants'), v.null()), handler: (ctx, args) => saveStaffGrant(ctx, ctx.staff.email, args),
});

/** Resending renews the existing invitation; expiring prevents claim. Neither sends an email. */
export const updateInvitation = staffMutation({
  capability: 'manageTeam', args: { grantId: v.id('staffGrants'), expectedRevision: v.number(), action: v.union(v.literal('resend'), v.literal('expire')) }, handler: async (ctx, args) => {
  const actor = ctx.staff;
  const grant = await ctx.db.get(args.grantId);
  if (grant?.role === 'owner') throw new ConvexError(OWNER_MANAGEMENT_MESSAGE);
  if (!grant || grant.tokenIdentifier) throw new ConvexError('No unclaimed invitation');
  if ((grant.revision ?? 0) !== args.expectedRevision) throw new ConvexError('Invitation changed. Review the current invitation before trying again.');
  if (args.action === 'resend') await requireResendable(ctx, grant);
  const expiresAt = Date.now() + (args.action === 'resend' ? STAFF_INVITATION_TTL_MS : 0);
  await ctx.db.patch(grant._id, { inviteExpiresAt: expiresAt, revision: (grant.revision ?? 0) + 1, updatedAt: Date.now(), updatedByEmail: actor.email });
  await appendRecordHistory(ctx, { entityType: 'staffGrant', entityId: grant._id, actor: actor.email, kind: args.action, after: { expiresAt } });
  return { expiresAt };
} });

