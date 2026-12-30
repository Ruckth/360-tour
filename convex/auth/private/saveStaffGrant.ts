import { ConvexError, type Infer } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { customerPermissionsFor, readAccess, roleDesk, storeAccess, type CustomerPermission, type DeskSwitches } from '../../shared/customerPermissions';
import { RESORT_BRANCH_KEY } from '../../shared/resortBranch';
import { STAFF_INVITATION_TTL_MS, type staffRole } from '../../shared/staffTypes';
import { OWNER_MANAGEMENT_MESSAGE } from './owners';
import { findStaffGrantByEmail, validStaffEmail } from './staffAccess';
import { chosenBranches, isVisitTeam, leftVisitTeam, MAX_REGISTER_VILLAS, recordLeft, recordTillChosen, refuseLoneRefund, refuseTill, unlinkOnRevoke } from './visitTeam';

export type StaffGrantChange = {
  email: string;
  role: Infer<typeof staffRole> | null;
  branchIds: Id<'branches'>[];
  registrationPropertyIds?: Id<'properties'>[];
  expectedGrant: { id: Id<'staffGrants'>; revision: number } | null;
  /** Their desk switches. Left out: as they are, or what a new role opens. */
  desk?: DeskSwitches;
  /** Take their customer page list away, for the role's normal access. The desk switches stay. */
  dropList?: boolean;
  confirmTill?: boolean;
};

/** What a new invitation depends on, for a caller that shows it before saving. saveStaffGrant asks the same again. */
export async function reviewNewInvite(ctx: Pick<QueryCtx, 'db'>, input: { email: string; branchIds: Id<'branches'>[] }) {
  const email = validStaffEmail(input.email);
  const old = await findStaffGrantByEmail(ctx, email);
  const wasVisitTeam = !old && await leftVisitTeam(ctx, email);
  return { email, old, wasVisitTeam, branches: old || wasVisitTeam ? [] : await chosenBranches(ctx, input.branchIds) };
}

/** Their customer page list after the save: with the till back it needs `money`, and an empty one made by "No till" goes. */
function listAfter(list: CustomerPermission[] | undefined, opensTill: boolean, role: 'manager' | 'cashier') {
  if (!list || !opensTill) return list;
  return list.length ? role === 'manager' ? list : [...list, 'money' as const] : undefined;
}

/**
 * Invite, change or revoke one person's desk access, for the Team screen (auth/staffAccess.ts setGrant) and Ask AI's
 * invite. The caller checked that `actor` may manage the team. Sends nothing: the person signs in with that email.
 */
export async function saveStaffGrant(ctx: MutationCtx, actor: string, args: StaffGrantChange) {
  const email = validStaffEmail(args.email);
  const old = await findStaffGrantByEmail(ctx, email);
  if (old?.role === 'owner') throw new ConvexError(OWNER_MANAGEMENT_MESSAGE);
  const expected = args.expectedGrant;
  if (expected === null && old) throw new ConvexError('This person already has desk access or an invitation. Review their Team entry.');
  if (expected && (old?._id !== expected.id || (old.revision ?? 0) !== expected.revision)) {
    throw new ConvexError('Desk access changed. Review the current role and branches before trying again.');
  }
  if (args.role === null) {
    if (old) {
      const staffId = await unlinkOnRevoke(ctx, old);
      // Their LINE links end with their access (notifications; this layer can't import it).
      await ctx.scheduler.runAfter(0, internal.notifications.staff.accessRemoved, { grantId: old._id, ...(old.tokenIdentifier && staffId ? { staffId } : {}) });
      await appendRecordHistory(ctx, { entityType: 'staffGrant', entityId: old._id, actor: actor, kind: 'revoked', before: { email, role: old.role, branchIds: old.branchIds, registrationPropertyIds: old.registrationPropertyIds ?? [], ...(old.customerAccess ? { customerAccess: old.customerAccess, staffId } : {}) } });
      await recordLeft(ctx, old, actor);
      await ctx.db.delete(old._id);
    }
    return null;
  }
  const was = readAccess(old?.role ?? null, old?.customerAccess), kept = old?.role === args.role ? was.desk : { ...roleDesk(args.role), noTill: was.desk.noTill && args.role === 'cashier' };
  const desk = args.desk ?? kept;
  const list = args.dropList ? undefined : was.list;
  if (list && args.role !== 'manager') refuseLoneRefund(list);
  const { branchIds } = args;
  const branches = await chosenBranches(ctx, branchIds);
  const closed = desk.noTill && args.role === 'cashier';
  // Someone the till was closed to: choosing a desk role with Checkout, or a manager's role, opens it.
  const opensTill = !closed && (old ? isVisitTeam(old) && (args.role === 'manager' || args.desk !== undefined || args.dropList === true) : await leftVisitTeam(ctx, email));
  if (opensTill && !args.confirmTill) refuseTill();
  const customerAccess = storeAccess(args.role, listAfter(list, opensTill, args.role), desk);
  // Villas are a resort manager's, or anyone's who checks guests in or whose own list opens guest registration.
  const opensRegister = args.role === 'manager' || desk.bookings && !closed || customerPermissionsFor(args.role, list).includes('ids');
  const registrationPropertyIds = opensRegister && branches.some(branch => branch.key === RESORT_BRANCH_KEY)
    ? args.registrationPropertyIds ?? old?.registrationPropertyIds ?? [] : [];
  if (registrationPropertyIds.length > MAX_REGISTER_VILLAS || new Set(registrationPropertyIds).size !== registrationPropertyIds.length) {
    throw new ConvexError('Select at most 100 distinct villas.');
  }
  if (args.registrationPropertyIds?.length && (registrationPropertyIds.length === 0 ||
    (await Promise.all(registrationPropertyIds.map(id => ctx.db.get(id)))).some(property => !property))) {
    throw new ConvexError('Choose existing villas for a resort manager.');
  }
  const now = Date.now();
  const fields = { email, role: args.role, branchIds, registrationPropertyIds, customerAccess, revision: (old?.revision ?? 0) + 1, updatedAt: now, updatedByEmail: actor };
  const id = old ? old._id : await ctx.db.insert('staffGrants', { ...fields, inviteExpiresAt: now + STAFF_INVITATION_TTL_MS, createdAt: now });
  if (old) await ctx.db.patch(id, fields);
  if (opensTill) await recordTillChosen(ctx, email, actor);
  await appendRecordHistory(ctx, { entityType: 'staffGrant', entityId: id, actor: actor, kind: old ? 'updated' : 'invited', ...(old ? { before: { role: old.role, branchIds: old.branchIds, registrationPropertyIds: old.registrationPropertyIds ?? [], ...(old.customerAccess ? { customerAccess: old.customerAccess } : {}) } } : {}), after: { email, role: args.role, branchIds, registrationPropertyIds, ...(customerAccess ? { customerAccess } : {}) } });
  return id;
}
