import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { cleanCustomerAccess, customerPermissionsFor, LONE_REFUND, loneRefund, readAccess, roleDesk, storeAccess, withoutTill, type CustomerPermission } from '../../shared/customerPermissions';
import { refuse } from '../../shared/refuse';
import { RESORT_BRANCH_KEY } from '../../shared/resortBranch';
import { STAFF_INVITATION_TTL_MS } from '../../shared/staffTypes';
import { listAssignedBranches, readBranch } from '../../branches/model';
import { marketingInvitationExpired } from './marketingAccess';
import { findStaffGrantByEmail, staffInvitationExpiry, validStaffEmail } from './staffAccess';

/**
 * People with their own list of switches (staffGrants.customerAccess): how a list and the link to a
 * service person follow the grant when it is invited, claimed, changed and removed. "Visit team" means
 * someone the till is closed to (withoutTill): "No till" in Team, or a list without `money`. What the list opens is private/customerAccess.
 */

type Grant = Pick<Doc<'staffGrants'>, 'role' | 'customerAccess'>;
export const isVisitTeam = (grant: Grant) => withoutTill(grant.role, grant.customerAccess);

/** The history of who left the Visit team, by email: the grant itself is gone by then. Owner only (settings/recordHistory). */
export const VISIT_TEAM_HISTORY = 'visitTeam';

/** Whoever last left under this email was Visit team, and the owner hasn't chosen the till for them since. */
export async function leftVisitTeam(ctx: Pick<QueryCtx, 'db'>, email: string) {
  const last = await ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', VISIT_TEAM_HISTORY).eq('entityId', email)).order('desc').first();
  return last?.kind === 'left';
}

/** Keeps which of the two someone was when their access goes, so inviting them again asks. */
export async function recordLeft(ctx: MutationCtx, grant: Doc<'staffGrants'>, actor: string) {
  if (isVisitTeam(grant)) await appendRecordHistory(ctx, { entityType: VISIT_TEAM_HISTORY, entityId: grant.email, actor, kind: 'left', before: { role: grant.role, customerAccess: grant.customerAccess } });
}

export async function recordTillChosen(ctx: MutationCtx, email: string, actor: string) {
  await appendRecordHistory(ctx, { entityType: VISIT_TEAM_HISTORY, entityId: email, actor, kind: 'till_chosen' });
}

/** The owner has to say that this person gets Checkout; nothing gives it to a Visit team member on the way. */
export function refuseTill(): never {
  throw new ConvexError({ code: 'TILL_CHOICE', message: 'This person has no Checkout. Choose whether they should get Checkout now.' });
}

/** For every way a list is saved, and for a role change that keeps one. */
export function refuseLoneRefund(list: readonly CustomerPermission[]) {
  if (loneRefund(list)) refuse('refused', LONE_REFUND);
}

const linkOfToken = (ctx: QueryCtx, tokenIdentifier: string) =>
  ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique();
const linkOfStaff = (ctx: QueryCtx, staffId: Id<'staff'>) =>
  ctx.db.query('serviceStaffIdentities').withIndex('by_staffId', q => q.eq('staffId', staffId)).unique();

/** Whether this sign-in belongs to someone who performs services, so My services has something to show them. */
export async function performsServices(ctx: QueryCtx, tokenIdentifier: string) {
  const link = await linkOfToken(ctx, tokenIdentifier);
  return link !== null && (await ctx.db.get(link.staffId))?.status === 'active';
}

/** The sign-in this service person already has, when somebody still holds it. A link left behind by a removed grant doesn't count. */
async function heldBy(ctx: QueryCtx, staffId: Id<'staff'>) {
  const link = await linkOfStaff(ctx, staffId);
  if (!link) return { link: null, grant: null };
  const grant = await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', link.tokenIdentifier)).first();
  return { link, grant };
}

/** Grants read to find another open invitation for the same service person; the Team page's own limit. */
const TEAM_READ = 501;

const expired = (grant: Doc<'staffGrants'>, now = Date.now()) => (staffInvitationExpiry(grant) ?? Infinity) <= now;

/** Refuses a service person with a sign-in of their own, or named by another invitation that can still be accepted. An expired one holds nobody. */
async function requireFreeStaff(ctx: QueryCtx, staff: Doc<'staff'>, self?: Id<'staffGrants'>) {
  if ((await heldBy(ctx, staff._id)).grant) refuse('refused', `${staff.name} already has a sign-in. Remove that link in Therapists first.`);
  const grants = await ctx.db.query('staffGrants').take(TEAM_READ);
  if (grants.some(grant => grant.pendingStaffId === staff._id && grant._id !== self && !expired(grant))) refuse('refused', `${staff.name} already has an open invitation.`);
}

/** The service person an invitation names: active and free. */
export async function invitedStaff(ctx: QueryCtx, staffId: Id<'staff'>) {
  const staff = await ctx.db.get(staffId);
  if (staff?.status !== 'active') refuse('refused', 'Choose someone who is active in Therapists.');
  await requireFreeStaff(ctx, staff);
  return staff;
}

/** Before an invitation is opened again: while it was closed, its service person may have gone to someone else. */
export async function requireResendable(ctx: QueryCtx, invite: Doc<'staffGrants'>) {
  const staff = invite.pendingStaffId ? await ctx.db.get(invite.pendingStaffId) : null;
  if (staff) await requireFreeStaff(ctx, staff, invite._id);
}

/**
 * When someone with a list accepts: their sign-in belongs to the service person of this invitation, or
 * to nobody. A link from an earlier time is dropped, so an old one never comes back with a new list.
 * Someone else who got the service person in the meantime keeps them.
 */
export async function linkOnClaim(ctx: MutationCtx, invite: Doc<'staffGrants'>, tokenIdentifier: string): Promise<Id<'staff'> | null> {
  // Desk switches alone are no list: like anyone with the till, they keep the link they had.
  if (!readAccess(invite.role, invite.customerAccess).list) return null;
  const mine = await linkOfToken(ctx, tokenIdentifier);
  const staff = invite.pendingStaffId ? await ctx.db.get(invite.pendingStaffId) : null;
  const wanted = staff?.status === 'active' ? staff._id : null;
  if (mine && mine.staffId === wanted) return wanted;
  if (mine) await ctx.db.delete(mine._id);
  if (!wanted) return null;
  const { link, grant } = await heldBy(ctx, wanted);
  if (grant && grant._id !== invite._id) return null;
  if (link) await ctx.db.patch(link._id, { tokenIdentifier });
  else await ctx.db.insert('serviceStaffIdentities', { staffId: wanted, tokenIdentifier });
  return wanted;
}

/**
 * When a Visit team member's access goes, the link goes with it. Anyone with the till keeps it, as
 * before lists: it also says whose commission their past sales are.
 */
export async function unlinkOnRevoke(ctx: MutationCtx, grant: Doc<'staffGrants'>): Promise<Id<'staff'> | null> {
  if (!isVisitTeam(grant) || !grant.tokenIdentifier) return grant.pendingStaffId ?? null;
  const link = await linkOfToken(ctx, grant.tokenIdentifier);
  if (link) await ctx.db.delete(link._id);
  return link?.staffId ?? null;
}

/** 1 or more branches, each once and none archived. */
export async function chosenBranches(ctx: Pick<QueryCtx, 'db'>, branchIds: readonly Id<'branches'>[]) {
  if (branchIds.length === 0) refuse('team_branch', 'Select at least one branch.');
  if (new Set(branchIds).size !== branchIds.length) refuse('team_branch', 'Select each branch only once.');
  const branches = await Promise.all(branchIds.map(id => readBranch(ctx, id)));
  if (branches.some(branch => !branch || branch.state === 'archived')) refuse('team_branch', 'Select existing branches that are not archived.');
  return branches.filter(branch => branch !== null);
}

export const MAX_REGISTER_VILLAS = 100;
/** The villas whose guest register someone may open: up to 100, each once, all existing, and only for the resort branch. */
export async function chosenVillas(ctx: QueryCtx, propertyIds: readonly Id<'properties'>[], branches: readonly Pick<Doc<'branches'>, 'key'>[]) {
  if (propertyIds.length > MAX_REGISTER_VILLAS || new Set(propertyIds).size !== propertyIds.length) throw new ConvexError(`Select at most ${MAX_REGISTER_VILLAS} distinct villas.`);
  if (!propertyIds.length) return [];
  if (!branches.some(branch => branch.key === RESORT_BRANCH_KEY)) throw new ConvexError('Villas belong to the resort branch. Add that branch first.');
  if ((await Promise.all(propertyIds.map(id => ctx.db.get(id)))).some(property => !property)) throw new ConvexError('Choose existing villas.');
  return [...propertyIds];
}

/** Everyone with access or an invitation, and the service person each one is or is invited as. At most 500, as Team. */
export async function readGrantLists(ctx: QueryCtx) {
  const [grants, links] = await Promise.all([ctx.db.query('staffGrants').take(TEAM_READ), ctx.db.query('serviceStaffIdentities').take(TEAM_READ)]);
  if (grants.length === TEAM_READ) throw new ConvexError('Team is too large for this view. Contact support.');
  const byToken = new Map(links.map(link => [link.tokenIdentifier, link.staffId]));
  return { grants, staffOf: (grant: Doc<'staffGrants'>) => grant.pendingStaffId ?? (grant.tokenIdentifier ? byToken.get(grant.tokenIdentifier) : undefined) ?? null };
}

/** Stock roles read for the whole team at once: 500 people at a handful of branches. */
const STOCK_READ = 2001;
/**
 * What else each person opens beside their list, as it counts for them now: their Marketing role, and
 * whether they hold a stock role (which needs Checkout). An invitation that can still be accepted counts.
 */
export async function readOtherAccess(ctx: QueryCtx) {
  const [marketing, stock] = await Promise.all([ctx.db.query('marketingGrants').take(TEAM_READ), ctx.db.query('stockGrants').take(STOCK_READ)]);
  if (marketing.length === TEAM_READ || stock.length === STOCK_READ) throw new ConvexError('Team is too large for this view. Contact support.');
  const byToken = new Map(marketing.flatMap(row => row.tokenIdentifier ? [[row.tokenIdentifier, row.role] as const] : []));
  const byEmail = new Map(marketing.flatMap(row => row.tokenIdentifier || marketingInvitationExpired(row) ? [] : [[row.email, row.role] as const]));
  const atStock = new Set(stock.filter(row => Object.values(row.roles).some(Boolean)).map(row => `${row.staffGrantId} ${row.branchId}`));
  return (grant: Doc<'staffGrants'>) => ({
    marketing: grant.role === 'owner' ? null : byToken.get(grant.tokenIdentifier ?? '') ?? byEmail.get(grant.email) ?? null,
    stock: grant.role !== 'owner' && !isVisitTeam(grant) && grant.branchIds.some(branchId => atStock.has(`${grant._id} ${branchId}`)),
  });
}

const listed = (grant: Pick<Doc<'staffGrants'>, 'role' | 'customerAccess' | 'registrationPropertyIds'>) =>
  ({ role: grant.role, customerAccess: grant.customerAccess ?? null, registrationPropertyIds: grant.registrationPropertyIds ?? [] });

/** Saves a person's list, with who changed it, before and after. The caller checked who may. */
export async function saveGrantList(ctx: MutationCtx, grant: Doc<'staffGrants'>, next: { access: readonly CustomerPermission[] | null; registrationPropertyIds?: readonly Id<'properties'>[]; confirmTill?: boolean }, actor: string) {
  const list = next.access === null ? undefined : cleanCustomerAccess(next.access);
  if (list) refuseLoneRefund(list);
  // Their desk switches stay as Team set them; only getting `money` or today's rules back ends "No till".
  const { desk } = readAccess(grant.role, grant.customerAccess), role = grant.role === 'manager' ? 'manager' : 'cashier';
  const customerAccess = storeAccess(role, list, { ...desk, noTill: desk.noTill && list !== undefined && !list.includes('money') });
  // Adding `money` in the table is the owner choosing the till; dropping the whole list isn't, so it asks.
  const opensTill = isVisitTeam(grant) && !isVisitTeam({ role: grant.role, customerAccess });
  if (opensTill && next.access === null && !next.confirmTill) refuseTill();
  const register = grant.role === 'manager' || desk.bookings || customerPermissionsFor(grant.role, list).includes('ids');
  const kept = grant.registrationPropertyIds ?? [];
  const registrationPropertyIds = !register && next.access === null ? []
    : next.registrationPropertyIds ? await chosenVillas(ctx, next.registrationPropertyIds, await listAssignedBranches(ctx, grant.branchIds)) : kept;
  const before = listed(grant), after = listed({ role: grant.role, customerAccess, registrationPropertyIds });
  const revision = grant.revision ?? 0;
  if (JSON.stringify(before) === JSON.stringify(after)) return { revision };
  await ctx.db.patch(grant._id, { customerAccess, registrationPropertyIds, revision: revision + 1, updatedAt: Date.now(), updatedByEmail: actor });
  await appendRecordHistory(ctx, { entityType: 'staffGrant', entityId: grant._id, actor, kind: 'permissions', before: { email: grant.email, ...before }, after: { email: grant.email, ...after } });
  if (opensTill) await recordTillChosen(ctx, grant.email, actor);
  return { revision: revision + 1 };
}

/** One write: the invitation has its list, villas and service person from the first moment. */
export async function inviteVisitTeam(ctx: MutationCtx, args: {
  email: string; branchIds: Id<'branches'>[]; access: readonly CustomerPermission[]; registrationPropertyIds: readonly Id<'properties'>[]; staffId: Id<'staff'> | null;
}, actor: string) {
  const email = validStaffEmail(args.email);
  if (await findStaffGrantByEmail(ctx, email)) throw new ConvexError('This person already has access or an open invitation. Change their switches in the table.');
  const list = cleanCustomerAccess(args.access);
  if (!list.length) throw new ConvexError('Turn on at least one switch.');
  if (list.includes('money') || list.includes('refund')) throw new ConvexError('Visit team has no Checkout. Invite people who take payments in Team.');
  const branches = await chosenBranches(ctx, args.branchIds);
  if (args.registrationPropertyIds.length && !list.includes('ids')) throw new ConvexError('Villas need the switch for guest registration.');
  const registrationPropertyIds = await chosenVillas(ctx, args.registrationPropertyIds, branches);
  if (args.staffId) await invitedStaff(ctx, args.staffId);
  const customerAccess = storeAccess('cashier', list, { ...roleDesk('cashier'), noTill: true });
  const now = Date.now(), revision = 1;
  const grantId = await ctx.db.insert('staffGrants', {
    email, role: 'cashier', branchIds: args.branchIds, customerAccess, registrationPropertyIds, ...(args.staffId ? { pendingStaffId: args.staffId } : {}),
    revision, inviteExpiresAt: now + STAFF_INVITATION_TTL_MS, createdAt: now, updatedAt: now, updatedByEmail: actor,
  });
  await appendRecordHistory(ctx, { entityType: 'staffGrant', entityId: grantId, actor, kind: 'invited', after: { email, role: 'cashier', branchIds: args.branchIds, customerAccess, registrationPropertyIds, staffId: args.staffId } });
  return { grantId, revision };
}
