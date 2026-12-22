import type { PaginationOptions } from 'convex/server';
import { ConvexError, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { findStaffGrantByEmail, readStockGrant, readStockPolicy, stockGrantRoles, type StaffActor } from '../../auth/model';
import { appendRecordHistory } from '../../audit/model';
import { listBranchesForAccess, requireBranchAccess } from '../../branches/model';
import { readBudget } from '../../lib/readBudget';
import type { StockSellMode } from '../../shared/commerce/stock';
import { COUNT_RECOUNT_DEFAULT } from '../../shared/commerce/stockCount';
import { stockError, stockRead } from './stockLedger';
import { stockPage } from './stockOperations';

export type StockRoles = Infer<typeof stockGrantRoles>;
export type StockPermission = keyof StockRoles | 'read';
export const emptyStockRoles: StockRoles = {
  requester: false, approver: false, buyer: false, receiver: false, lead: false,
};

/** The actor's staff grant, which every per-branch stock grant hangs off. */
export async function readStaffGrantId(ctx: QueryCtx, actor: StaffActor) {
  return actor.grantId ?? (await ctx.db.query('staffGrants')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', actor.tokenIdentifier)).unique())?._id;
}

/**
 * Whether the stock grant gives any stock role at the branch: the `read` of readStockAccess, from the grant alone. For
 * filtering many branches before the full access (branch and policy reads) is built for the few that stay.
 */
/** The person's stock roles at a branch, from the one grant read. Says nothing about access to the branch itself. */
export async function readStockRoles(ctx: QueryCtx, staffGrantId: Id<'staffGrants'> | undefined, branchId: Id<'branches'>) {
  const grant = staffGrantId ? await stockRead(ctx, () => readStockGrant(ctx, branchId, staffGrantId)) : null;
  return grant?.roles ?? emptyStockRoles;
}

export async function readStockAccess(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>) {
  const branch = await requireBranchAccess(ctx, actor, branchId);
  const staffGrantId = await readStaffGrantId(ctx, actor);
  const [grant, policy] = await Promise.all([
    staffGrantId ? readStockGrant(ctx, branchId, staffGrantId) : null,
    stockRead(ctx, () => readStockPolicy(ctx, branchId)),
  ]);
  const roles = grant?.roles ?? emptyStockRoles;
  return {
    branch, ...roles, read: Object.values(roles).some(Boolean),
    directOrder: roles.buyer && (policy?.directOrder ?? false),
    directReceipt: roles.receiver && (policy?.directReceipt ?? false),
    policy: purchasingPolicy(policy),
    sellMode: sellModeOf(policy),
    blockUnlocked: policy?.blockUnlockedAt !== undefined,
    /** Stocktake recount rule in units and when a whole-branch count last posted. */
    countRecountUnits: policy?.countRecountUnits ?? COUNT_RECOUNT_DEFAULT,
    lastFullCountAt: policy?.lastFullCountAt ?? null,
    /** Whether the branch gets the 08:00 morning stock digest. */
    morningDigest: morningDigestOn(policy),
    /** `expectedRevision` for setStockMode (and the purchasing policy, which shares the row). */
    policyRevision: policy?.revision ?? 0,
  };
}

/** Who reads unit costs and stock value at a branch: the owner always, else its buyers and stock leads. */
export function canReadStockCost(actor: Pick<StaffActor, 'role'>, access: Pick<StockRoles, 'buyer' | 'lead'>) {
  return actor.role === 'owner' || access.buyer || access.lead;
}

/**
 * Stock costs (Stock › Valuation, its margins and losses): cost readers only, and all branches together only for the
 * owner. Returns the names of the branches the read covers.
 */
export async function requireCostReader(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, allBranches?: boolean) {
  const access = await readStockAccess(ctx, actor, branchId);
  if (!canReadStockCost(actor, access)) stockError('STOCK_FORBIDDEN', 'Only the owner, buyers and stock leads see stock costs.');
  if (!allBranches) return new Map([[branchId, access.branch.name]]);
  if (actor.role !== 'owner') stockError('STOCK_FORBIDDEN', 'Only the owner sees all branches together.');
  const branches = await listBranchesForAccess(ctx, actor);
  return new Map(branches.map(branch => [branch._id, branch.name]));
}

/**
 * Stock mode history carries reasons and who changed it: the owner sees every branch's, staff only
 * the branch they hold a stock role at.
 */
export async function canReadStockPolicyHistory(ctx: QueryCtx, actor: StaffActor, entityId: string | undefined) {
  if (actor.role === 'owner') return true;
  const branchId = entityId === undefined ? null : ctx.db.normalizeId('branches', entityId);
  return branchId !== null && (await readStockAccess(ctx, actor, branchId)).read;
}

/** The branch's checkout stock mode. The only place the default (Warn) lives. */
export function sellModeOf(policy: Doc<'stockBranchPolicies'> | null): StockSellMode {
  return policy?.sellMode ?? 'warn';
}

/** Whether the branch gets the morning stock digest. The only place the default (on) lives. */
export function morningDigestOn(policy: Doc<'stockBranchPolicies'> | null) {
  return policy?.morningDigest ?? true;
}

/** The branch's stock policy for a Stock settings save; refused when it moved past the revision the owner's sheet read. */
export async function readPolicyForSave(ctx: QueryCtx, branchId: Id<'branches'>, expectedRevision: number) {
  const current = await readStockPolicy(ctx, branchId);
  if ((current?.revision ?? 0) !== expectedRevision) stockError('STALE_STOCK_POLICY', 'This branch policy changed. Reload and try again.');
  return current;
}

/**
 * One Stock settings save (stock mode, recount rule or morning digest) on the branch's policy row: the next
 * revision, who changed it and when, and its history entry. Returns the new revision.
 */
export async function writeStockPolicy(ctx: MutationCtx, save: {
  branchId: Id<'branches'>; current: Doc<'stockBranchPolicies'> | null; actor: StaffActor;
  values: Partial<Pick<Doc<'stockBranchPolicies'>, 'sellMode' | 'countRecountUnits' | 'morningDigest'>>;
  history: { kind: string; before: object; after: object; reason?: string };
}) {
  const revision = (save.current?.revision ?? 0) + 1;
  const values = { ...save.values, revision, changedBy: save.actor.tokenIdentifier, changedAt: Date.now() };
  if (save.current) await ctx.db.patch(save.current._id, values);
  else await ctx.db.insert('stockBranchPolicies', { ...values, branchId: save.branchId, directOrder: false, directReceipt: false });
  await appendRecordHistory(ctx, { entityType: 'stockBranchPolicy', entityId: save.branchId, actor: save.actor.email, ...save.history });
  return revision;
}

/** Read inside the mutation that relies on it, never from a mode the browser cached. */
export async function readSellMode(ctx: QueryCtx, branchId: Id<'branches'>) {
  return sellModeOf(await stockRead(ctx, () => readStockPolicy(ctx, branchId)));
}

export type PurchasingPolicy = ReturnType<typeof purchasingPolicy>;
/** Over-delivery tolerance ceiling; larger overships always go to held goods. */
export const OVER_RECEIPT_TOLERANCE_MAX_PCT = 25;

/** Purchasing business policies with their off defaults. */
export function purchasingPolicy(policy: Doc<'stockBranchPolicies'> | null) {
  return {
    separateReceiving: policy?.separateReceiving ?? false,
    directOrderLimit: policy?.directOrderLimit ?? null,
    overReceiptTolerancePct: policy?.overReceiptTolerancePct ?? 0,
    receivingContact: policy?.receivingContact, receivingPhone: policy?.receivingPhone,
  };
}

type PolicyInput = {
  separateReceiving?: boolean; directOrderLimit?: number | null; overReceiptTolerancePct?: number;
  receivingContact?: string; receivingPhone?: string;
};

/** Validate the optional purchasing policy fields of a policy write. Omitted keys are left out (keep their value). */
export function purchasingPolicyPatch(input: PolicyInput): Partial<Doc<'stockBranchPolicies'>> {
  const patch: Partial<Doc<'stockBranchPolicies'>> = {};
  if (input.separateReceiving !== undefined) patch.separateReceiving = input.separateReceiving;
  if (input.directOrderLimit !== undefined) {
    const limit = input.directOrderLimit;
    if (limit !== null && (!Number.isSafeInteger(limit) || limit <= 0)) {
      throw new ConvexError({ code: 'INVALID_POLICY', message: 'The direct order limit must be a positive amount, or empty for no limit.' });
    }
    patch.directOrderLimit = limit ?? undefined;
  }
  if (input.overReceiptTolerancePct !== undefined) {
    const pct = input.overReceiptTolerancePct;
    if (!Number.isSafeInteger(pct) || pct < 0 || pct > OVER_RECEIPT_TOLERANCE_MAX_PCT) {
      throw new ConvexError({ code: 'INVALID_POLICY', message: `The over-delivery tolerance must be a whole percent from 0 to ${OVER_RECEIPT_TOLERANCE_MAX_PCT}.` });
    }
    patch.overReceiptTolerancePct = pct || undefined;
  }
  for (const field of ['receivingContact', 'receivingPhone'] as const) {
    const value = input[field];
    if (value === undefined) continue;
    const trimmed = value.trim();
    if (trimmed.length > 200) throw new ConvexError({ code: 'INVALID_POLICY', message: 'Receiving contact details are limited to 200 characters.' });
    patch[field] = trimmed || undefined;
  }
  return patch;
}

/** Bound staff who are the owner or assigned to the branch; invitations and removed staff don't count. */
export function activeAtBranch(staff: Doc<'staffGrants'> | null | undefined, branchId: Id<'branches'>): staff is Doc<'staffGrants'> {
  return !!staff?.tokenIdentifier && (staff.role === 'owner' || staff.branchIds.includes(branchId));
}

/** Other active approvers at the branch (bounded), for the single-approver warning. */
export async function otherApproverCount(ctx: QueryCtx, branchId: Id<'branches'>, exceptGrantId: Id<'staffGrants'> | undefined) {
  const grants = await ctx.db.query('stockGrants').withIndex('by_branch_staff', q => q.eq('branchId', branchId)).take(200);
  const candidates = grants.filter(grant => grant.roles.approver && grant.staffGrantId !== exceptGrantId);
  const staff = await Promise.all(candidates.map(grant => ctx.db.get(grant.staffGrantId)));
  // Only bound, assigned staff count; invitations and removed staff cannot approve.
  return staff.filter(row => activeAtBranch(row, branchId)).length;
}

/** Lead grants read for the approver rule. Past this many, the rule takes it that another lead can approve. */
const LEADS_READ = 50;

/**
 * Active stock leads at the branch, for the stocktake approver rule. Same eligibility as the go-live lead check:
 * bound staff who are the owner or assigned to the branch; invitations and removed staff don't count. `more`: the
 * branch has more lead grants than were read.
 */
export async function activeLeads(ctx: QueryCtx, branchId: Id<'branches'>) {
  const grants = await stockRead(ctx, () => ctx.db.query('stockGrants').withIndex('by_branch_lead', q =>
    q.eq('branchId', branchId).eq('roles.lead', true)).take(LEADS_READ + 1));
  const staff = await Promise.all(grants.slice(0, LEADS_READ).map(grant => stockRead(ctx, () => ctx.db.get(grant.staffGrantId))));
  return {
    staff: staff.filter(row => activeAtBranch(row, branchId)),
    more: grants.length > LEADS_READ,
  };
}

/** Lead grants `hasFewerThanTwoLeads` looks at. */
const LEADS_LOOKED = 10;

/**
 * Whether the branch certainly has fewer than two active stock leads (`activeLeads`' eligibility), from a short read.
 * False also where more lead grants than that leave it unknown.
 */
export async function hasFewerThanTwoLeads(ctx: QueryCtx, branchId: Id<'branches'>) {
  const grants = await stockRead(ctx, () => ctx.db.query('stockGrants').withIndex('by_branch_lead', q =>
    q.eq('branchId', branchId).eq('roles.lead', true)).take(LEADS_LOOKED + 1));
  let active = 0;
  for (const grant of grants.slice(0, LEADS_LOOKED)) {
    const staff = await stockRead(ctx, () => ctx.db.get(grant.staffGrantId));
    if (activeAtBranch(staff, branchId) && ++active === 2) return false;
  }
  return grants.length <= LEADS_LOOKED;
}

export async function requireStockAccess(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, permission: StockPermission) {
  const access = await readStockAccess(ctx, actor, branchId);
  if (!access[permission]) {
    throw new ConvexError({ code: 'STOCK_FORBIDDEN', message: 'You do not have the required stock permission for this branch.' });
  }
  return access;
}

export async function listBranchStockGrants(
  ctx: QueryCtx,
  branchId: Id<'branches'>,
  paginationOpts: PaginationOptions,
  email?: string,
  rawSearch?: string,
) {
  const options = stockPage(paginationOpts);
  const exactEmail = email?.trim();
  if (exactEmail && exactEmail.length > 254) stockError('INVALID_EMAIL', 'Email search is limited to 254 characters.');
  const partialTerm = rawSearch?.trim();
  if (partialTerm && partialTerm.length > 254) stockError('INVALID_EMAIL', 'Staff search is limited to 254 characters.');

  const readName = async (staff: Doc<'staffGrants'>): Promise<string | null> => staff.displayName ?? null;

  const enrich = async (staff: Doc<'staffGrants'>, loadedName?: string | null) => {
    const [grant, name] = await Promise.all([
      readStockGrant(ctx, branchId, staff._id), loadedName === undefined ? readName(staff) : loadedName,
    ]);
    return {
      staffGrantId: staff._id,
      email: staff.email,
      name: name ?? undefined,
      role: staff.role,
      stockGrant: grant && { roles: grant.roles, revision: grant.revision },
    };
  };

  if (exactEmail) {
    const match = await stockRead(ctx, () => findStaffGrantByEmail(ctx, exactEmail.toLowerCase()));
    const eligible = match && (match.role === 'owner' || match.branchIds.includes(branchId)) ? [match] : [];
    return { isDone: true, continueCursor: '', page: await Promise.all(eligible.map(staff => enrich(staff))) };
  }

  // Stream staffGrants from keyset cursor (creationTime|id), checking branch eligibility and search before enriching displayed rows only.
  const needle = partialTerm?.toLowerCase();
  const cursorMatch = options.cursor ? /^(\d+(?:\.\d+)?)\|(.+)$/.exec(options.cursor) : null;
  const cursorTime = cursorMatch ? Number(cursorMatch[1]) : undefined;
  const cursorId = cursorMatch ? cursorMatch[2] : undefined;
  const budget = readBudget(ctx);
  budget.range();
  const MAX_SCAN = 500;
  const matched: { staff: Doc<'staffGrants'>; name?: string | null }[] = [];
  let scanned = 0;
  let lastScanned: Doc<'staffGrants'> | null = null;
  let hitScanCap = false;

  const stream = cursorTime !== undefined
    ? ctx.db.query('staffGrants').withIndex('by_creation_time', q => q.gte('_creationTime', cursorTime))
    : ctx.db.query('staffGrants').withIndex('by_creation_time');

  for await (const staff of stream) {
    if (cursorTime !== undefined && cursorId !== undefined && staff._creationTime === cursorTime && staff._id <= cursorId) {
      continue;
    }
    if (scanned >= MAX_SCAN) {
      hitScanCap = true;
      break;
    }
    scanned++;
    lastScanned = staff;
    budget.document(staff);
    budget.assert();
    if (staff.role !== 'owner' && !staff.branchIds.includes(branchId)) continue;

    let name: string | null | undefined;
    if (needle && !staff.email.toLowerCase().includes(needle)) {
      name = await readName(staff);
      if (!name?.toLowerCase().includes(needle)) continue;
    }
    matched.push({ staff, name });
    if (matched.length > options.numItems) break;
  }

  const hasMore = matched.length > options.numItems || hitScanCap;
  const pageRows = matched.slice(0, options.numItems);
  const cursorRow = matched.length > options.numItems
    ? pageRows[pageRows.length - 1]?.staff ?? lastScanned
    : lastScanned;
  const continueCursor = hasMore && cursorRow ? `${cursorRow._creationTime}|${cursorRow._id}` : '';
  return {
    isDone: !hasMore,
    continueCursor,
    page: await Promise.all(pageRows.map(({ staff, name }) => enrich(staff, name))),
  };
}
