import type { Infer } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readStockGrant, readStockPolicy, type StaffActor } from '../../auth/model';
import { appendRecordHistory } from '../../audit/model';
import { readBudget, reserveWrites } from '../../lib/readBudget';
import { sha256 } from '../../shared/displayTokens';
import type { countEntryMode, countLineStatus, countScopeInput } from '../stockValidators';
import { readStockAccess } from './stockAccess';
import { expansionError, maxActiveLots, physicalLots, readBinPositions, readsTracking, stockText as lotText } from './stockAvailability';
import { findStockSku } from './stockCatalog';
import { legacyUnattributedLotCode, readLotMovement } from './stockExpansionLedger';
import { readStockLevel, stockError, stockRead } from './stockLedger';
import { STOCK_LINE_LIMIT, stockOperationKey, stockPage } from './stockOperations';
import type { PaginationOptions } from 'convex/server';

/** Absent branch rule: a line this many units off needs a recount or a reason. */
export const COUNT_RECOUNT_DEFAULT = 4;
export const COUNT_MAX_QUANTITY = 1_000_000;
export const COUNT_ITEM_LIMIT = 500;
/** A round never holds more lines than this; the rest is counted in another round. */
export const COUNT_LINE_CAP = 5_000;
/** Source rows read per scheduled prepare run (a lot-tracked item adds one line per lot in stock). */
const PREPARE_PAGE = 50;
const MAX_COUNTERS = 20;
/** Receipt-like movements read per kind when looking for stock that arrived after the start. */
const NEW_STOCK_LIMIT = 200;
const NEW_STOCK_KINDS = [
  'opening', 'purchase_receipt', 'direct_receipt', 'transfer_in', 'return', 'taken_back', 'adjust', 'correction', 'lot_adjustment',
] as const;

type Session = Doc<'stockCountSessions'>;
type Line = Doc<'stockCountLines'>;
type LineSeed = Omit<Line, '_id' | '_creationTime'>;
export type CountScopeInput = Infer<typeof countScopeInput>;
export type CountEntryInput = {
  lineId: Id<'stockCountLines'>; quantity: number; mode: Infer<typeof countEntryMode>; clientKey: string; expectedRevision: number;
};

// ── Access ────────────────────────────────────────────────────────────────

/** Stock roles plus the owner, who may start, count and lead any round. */
export async function readCountAccess(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>) {
  const access = await readStockAccess(ctx, actor, branchId);
  const owner = actor.role === 'owner';
  return {
    ...access, owner,
    canRead: access.read || owner,
    canLead: access.lead || owner,
    canCount: access.lead || access.receiver || owner,
  };
}
type CountAccess = Awaited<ReturnType<typeof readCountAccess>>;

export async function requireCountAccess(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, need: 'canRead' | 'canLead' | 'canCount') {
  const access = await readCountAccess(ctx, actor, branchId);
  if (!access[need]) stockError('STOCK_FORBIDDEN', 'You do not have the required stock permission for this branch.');
  return access;
}

/** Any lead or receiver may count, unless the round names its counters: then only them. */
function isCounter(session: Session, actor: StaffActor, access: CountAccess) {
  return access.canCount && (!session.counters?.length || (actor.grantId !== undefined && session.counters.includes(actor.grantId)));
}

function requireCounter(session: Session, actor: StaffActor, access: CountAccess) {
  if (!access.canCount) stockError('STOCK_FORBIDDEN', 'You do not have the required stock permission for this branch.');
  if (!isCounter(session, actor, access)) stockError('COUNT_NOT_COUNTER', 'You’re not a counter on this count.');
}

function requireTakingCounts(session: Session) {
  if (session.state !== 'counting' && session.state !== 'recount') {
    stockError('COUNT_NOT_COUNTING', 'This count isn’t taking counts now.');
  }
}

export async function readCountSession(ctx: QueryCtx, branchId: Id<'branches'>, sessionId: Id<'stockCountSessions'>) {
  const session = await stockRead(ctx, () => ctx.db.get(sessionId));
  if (!session || session.branchId !== branchId) stockError('COUNT_NOT_FOUND', 'This count was not found in the selected branch.');
  return session;
}

function readOpenSession(ctx: QueryCtx, branchId: Id<'branches'>) {
  return stockRead(ctx, () => ctx.db.query('stockCountSessions')
    .withIndex('by_branchId_and_open', q => q.eq('branchId', branchId).eq('open', true)).first());
}

function sessionLinesForVariant(ctx: QueryCtx, sessionId: Id<'stockCountSessions'>, variantId: Id<'productVariants'>) {
  return stockRead(ctx, () => ctx.db.query('stockCountLines')
    .withIndex('by_sessionId_and_variantId', q => q.eq('sessionId', sessionId).eq('variantId', variantId)).take(maxActiveLots + 50));
}

function countQuantity(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) stockError('INVALID_COUNT_QUANTITY', 'Enter a whole number, 0 or more.');
  if (value > COUNT_MAX_QUANTITY) stockError('INVALID_COUNT_QUANTITY', 'That number is too large.');
  return value;
}

// ── Labels ────────────────────────────────────────────────────────────────

async function itemLabel(ctx: QueryCtx, variant: Doc<'productVariants'>) {
  const name = variant.productName ?? (await stockRead(ctx, () => ctx.db.get(variant.productId)))?.name;
  return name ? `${name} · ${variant.label}` : variant.label;
}

/** Where the round counts: the bin or category name, or the branch name for whole-branch and Items rounds. */
export async function countScopeLabel(ctx: QueryCtx, session: Pick<Session, 'branchId' | 'scope'>) {
  if (session.scope.binId) {
    const bin = await stockRead(ctx, () => ctx.db.get(session.scope.binId!));
    if (bin) return bin.name;
  }
  if (session.scope.categoryId) {
    const category = await stockRead(ctx, () => ctx.db.get(session.scope.categoryId!));
    if (category) return category.name;
  }
  return (await stockRead(ctx, () => ctx.db.get(session.branchId)))?.name ?? 'this branch';
}

// ── Building lines ────────────────────────────────────────────────────────

function lineBase(session: Session, variant: Doc<'productVariants'>, label: string): LineSeed {
  return {
    sessionId: session._id, branchId: session.branchId, variantId: variant._id,
    barcode: variant.barcode?.trim() || undefined, sku: variant.sku, label,
    status: 'pending', snapshotOnHand: 0, snapshotRevision: 0, changed: false, overRule: false, recountRound: 0, revision: 0,
  };
}

/**
 * The lines one item contributes, each with its own snapshot: one per lot in stock for a lot-tracked
 * item, otherwise one. In a bin round only that bin's positions count.
 */
async function itemLines(ctx: QueryCtx, session: Session, variant: Doc<'productVariants'>, level?: Doc<'stockLevels'> | null): Promise<LineSeed[]> {
  const base = lineBase(session, variant, await itemLabel(ctx, variant));
  const tracked = Boolean(await readsTracking(ctx, variant._id));
  const scope = { branchId: session.branchId, variantId: variant._id };
  const binId = session.scope.binId;
  if (binId) {
    const positions = (await readBinPositions(ctx, scope)).filter(row => row.binId === binId && Boolean(row.lotId) === tracked);
    if (tracked) return positions.map(row => ({ ...base, lotId: row.lotId, binId, snapshotOnHand: row.quantity }));
    return [{ ...base, binId, snapshotOnHand: positions[0]?.quantity ?? 0 }];
  }
  if (tracked) {
    return (await physicalLots(ctx, scope)).map(row => ({ ...base, lotId: row.lotId, snapshotOnHand: row.onHand, snapshotRevision: row.revision ?? 0 }));
  }
  const balance = level === undefined ? await readStockLevel(ctx, session.branchId, variant._id) : level;
  return [{ ...base, snapshotOnHand: balance?.onHand ?? 0, snapshotRevision: balance?.revision ?? 0 }];
}

async function insertLines(ctx: MutationCtx, seeds: LineSeed[]) {
  reserveWrites(ctx, seeds.length);
  const ids: Id<'stockCountLines'>[] = [];
  for (const seed of seeds) ids.push(await ctx.db.insert('stockCountLines', seed));
  return ids;
}

function splitCursor(cursor: string, kind: Session['scope']['kind']) {
  if (!cursor) return { phase: kind === 'branch' ? 'levels' : kind, inner: null };
  const at = cursor.indexOf('|');
  return { phase: cursor.slice(0, at), inner: cursor.slice(at + 1) || null };
}

/**
 * One scheduled run of a round in `preparing`: reads one page of its source and inserts the lines,
 * then schedules the next page from the cursor kept on the round, or opens the round for counting.
 * A run whose cursor is not the round's current one does nothing, so a repeated run never adds lines twice.
 */
export async function prepareCountPage(ctx: MutationCtx, sessionId: Id<'stockCountSessions'>, cursor: string) {
  const session = await ctx.db.get(sessionId);
  if (!session || session.state !== 'preparing' || (session.prepareCursor ?? '') !== cursor) return null;
  const { phase, inner } = splitCursor(cursor, session.scope.kind);
  const page = { numItems: PREPARE_PAGE, cursor: inner };
  let lines = session.totals.lines;
  let capped = false;
  const add = async (seeds: LineSeed[]) => {
    const room = COUNT_LINE_CAP - lines;
    if (seeds.length > room) capped = true;
    lines += (await insertLines(ctx, seeds.slice(0, Math.max(0, room)))).length;
  };
  let next: string | null = null;
  if (phase === 'levels') {
    // Every balance row at the branch: archived items with stock or a pending recount are counted too.
    const result = await ctx.db.query('stockLevels').withIndex('by_branchId_and_needsRecount', q => q.eq('branchId', session.branchId)).paginate(page);
    for (const level of result.page) {
      if (capped) break;
      if (level.onHand === 0 && !level.needsRecount) continue;
      const variant = await ctx.db.get(level.variantId);
      if (variant) await add(await itemLines(ctx, session, variant, level));
    }
    next = result.isDone ? 'variants|' : `levels|${result.continueCursor}`;
  } else if (phase === 'variants') {
    const result = await ctx.db.query('productVariants').withIndex('by_active_product', q =>
      q.eq('status', 'active').lte('productStatus', 'active')).paginate(page);
    for (const variant of result.page) {
      if (capped) break;
      const productStatus = variant.productStatus ?? (await ctx.db.get(variant.productId))?.status;
      if (productStatus !== 'active') continue;
      const listed = await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId', q =>
        q.eq('sessionId', session._id).eq('variantId', variant._id)).first();
      if (!listed) await add(await itemLines(ctx, session, variant));
    }
    next = result.isDone ? null : `variants|${result.continueCursor}`;
  } else if (phase === 'items') {
    const offset = Number(inner ?? 0);
    const ids = (session.itemIds ?? []).slice(offset, offset + PREPARE_PAGE);
    for (const variantId of ids) {
      if (capped) break;
      const variant = await ctx.db.get(variantId);
      if (variant) await add(await itemLines(ctx, session, variant));
    }
    next = offset + PREPARE_PAGE < (session.itemIds?.length ?? 0) ? `items|${offset + PREPARE_PAGE}` : null;
  } else if (phase === 'bin') {
    const binId = session.scope.binId!;
    const result = await ctx.db.query('stockBinPositions').withIndex('by_branchId_and_binId', q =>
      q.eq('branchId', session.branchId).eq('binId', binId)).paginate(page);
    for (const position of result.page) {
      if (capped) break;
      const variant = await ctx.db.get(position.variantId);
      if (variant) await add([{ ...lineBase(session, variant, await itemLabel(ctx, variant)), binId, lotId: position.lotId, snapshotOnHand: position.quantity }]);
    }
    next = result.isDone ? null : `bin|${result.continueCursor}`;
  } else if (phase === 'category') {
    const result = await ctx.db.query('products').withIndex('by_categoryId_and_status', q =>
      q.eq('categoryId', session.scope.categoryId!).eq('status', 'active')).paginate({ numItems: 25, cursor: inner });
    for (const product of result.page) {
      if (capped) break;
      const variants = await ctx.db.query('productVariants').withIndex('by_productId', q => q.eq('productId', product._id)).take(100);
      for (const variant of variants) {
        if (variant.status === 'active' && !capped) await add(await itemLines(ctx, session, variant));
      }
    }
    next = result.isDone ? null : `category|${result.continueCursor}`;
  }
  const totals = { ...session.totals, lines };
  if (capped || next === null) {
    await ctx.db.patch(session._id, {
      state: 'counting', prepareCursor: undefined, totals, revision: session.revision + 1, ...(capped ? { partial: true } : {}),
    });
    return null;
  }
  await ctx.db.patch(session._id, { prepareCursor: next, totals });
  await ctx.scheduler.runAfter(0, internal.commerce.stockCount.prepareCountPage, { sessionId, cursor: next });
  return null;
}

// ── Start ─────────────────────────────────────────────────────────────────

async function validCounters(ctx: QueryCtx, branchId: Id<'branches'>, counters: Id<'staffGrants'>[] | undefined) {
  const unique = [...new Set(counters ?? [])];
  if (unique.length > MAX_COUNTERS) stockError('COUNT_COUNTER_INVALID', `Name at most ${MAX_COUNTERS} counters.`);
  for (const staffGrantId of unique) {
    const [staff, grant] = await Promise.all([
      stockRead(ctx, () => ctx.db.get(staffGrantId)), stockRead(ctx, () => readStockGrant(ctx, branchId, staffGrantId)),
    ]);
    const assigned = staff?.tokenIdentifier && (staff.role === 'owner' || staff.branchIds.includes(branchId));
    const canCount = staff?.role === 'owner' || grant?.roles.lead || grant?.roles.receiver;
    if (!assigned || !canCount) stockError('COUNT_COUNTER_INVALID', 'Choose counters who can count stock at this branch.');
  }
  return unique.length ? unique : undefined;
}

export async function startCountRound(ctx: MutationCtx, actor: StaffActor, args: {
  branchId: Id<'branches'>; operationKey: string; scope: CountScopeInput; blind?: boolean; counters?: Id<'staffGrants'>[];
}) {
  const { branchId, operationKey, ...payload } = args;
  const { branch } = await requireCountAccess(ctx, actor, branchId, 'canLead');
  const key = await stockOperationKey(ctx, actor, branchId, 'count_start', operationKey, payload);
  if (key.previous) return ctx.db.normalizeId('stockCountSessions', key.previous.resultId)!;
  if (await readOpenSession(ctx, branchId)) {
    stockError('COUNT_ALREADY_OPEN', `${branch.name} already has a count open. Finish or cancel it before you start another.`, { branchName: branch.name });
  }
  const input = args.scope;
  let itemIds: Id<'productVariants'>[] | undefined;
  if (input.kind === 'items') {
    if (input.variantIds.length > COUNT_ITEM_LIMIT) {
      stockError('COUNT_ITEMS_LIMIT', 'You can count up to 500 items in one round. Start another round for the rest.');
    }
    itemIds = [...new Set(input.variantIds)];
    if (!itemIds.length) stockError('COUNT_ITEMS_REQUIRED', 'Pick at least one item to count.');
  } else if (input.kind === 'bin') {
    const bin = await stockRead(ctx, () => ctx.db.get(input.binId));
    if (!bin || bin.branchId !== branchId) stockError('COUNT_BIN_NOT_FOUND', 'Choose a bin in this branch.');
    const first = await stockRead(ctx, () => ctx.db.query('stockBinPositions').withIndex('by_branchId_and_binId', q =>
      q.eq('branchId', branchId).eq('binId', input.binId)).first());
    if (!first) stockError('COUNT_BIN_EMPTY', `${bin.name} has no items. Choose another bin.`, { binName: bin.name });
  } else if (input.kind === 'category') {
    if (!await stockRead(ctx, () => ctx.db.get(input.categoryId))) stockError('COUNT_CATEGORY_NOT_FOUND', 'This product category no longer exists.');
  }
  const counters = await validCounters(ctx, branchId, args.counters);
  const policy = await stockRead(ctx, () => readStockPolicy(ctx, branchId));
  const now = Date.now();
  const scope = {
    kind: input.kind,
    ...(input.kind === 'bin' ? { binId: input.binId } : {}),
    ...(input.kind === 'category' ? { categoryId: input.categoryId } : {}),
  };
  const sessionId = await ctx.db.insert('stockCountSessions', {
    branchId, scope, itemIds, blind: args.blind ?? true, salesMode: 'keep', state: 'preparing', open: true, counters,
    recountUnits: policy?.countRecountUnits ?? COUNT_RECOUNT_DEFAULT,
    createdBy: actor.tokenIdentifier, createdByLabel: actor.email, startedAt: now, lastActivityAt: now,
    totals: { lines: 0, counted: 0, changed: 0, overRule: 0 }, postedLines: 0, skippedLines: 0, revision: 0,
  });
  await appendRecordHistory(ctx, {
    entityType: 'stockCount', entityId: sessionId, actor: actor.email, kind: 'count_started',
    after: { scope: scope.kind, blind: args.blind ?? true, items: itemIds?.length, counters: counters?.length ?? 0 },
  });
  await ctx.scheduler.runAfter(0, internal.commerce.stockCount.prepareCountPage, { sessionId, cursor: '' });
  await key.save('count', sessionId);
  return sessionId;
}

// ── Count sheet reads (never a system number while blind) ─────────────────

/** A count-sheet line. System numbers are added only for an open (not blind) round. */
async function sheetLine(ctx: QueryCtx, line: Line, blind: boolean) {
  const lot = line.lotId ? await stockRead(ctx, () => ctx.db.get(line.lotId!)) : null;
  return {
    _id: line._id, variantId: line.variantId, lotId: line.lotId, binId: line.binId, foundLot: line.foundLot,
    lotCode: lot?.code ?? line.foundLot?.code, lotExpiresAt: lot?.expiresAt ?? line.foundLot?.expiresAt,
    label: line.label, sku: line.sku, barcode: line.barcode, status: line.status,
    countedQty: line.countedQty, countedAt: line.countedAt, recountRound: line.recountRound, revision: line.revision,
    addedAfterStart: line.addedAfterStart,
    ...(blind ? {} : {
      snapshotOnHand: line.snapshotOnHand, systemAtCount: line.systemAtCount, diff: line.diff, changed: line.changed, overRule: line.overRule,
    }),
  };
}

/** Counts a paged read against the invocation's read budget, as the other stock lists do. */
function budgetPage(ctx: QueryCtx, rows: unknown[]) {
  const budget = readBudget(ctx);
  budget.range();
  for (const row of rows) budget.document(row);
  budget.assert();
}

function sheetTotals(session: Session) {
  const { lines, counted, changed, overRule } = session.totals;
  return session.blind ? { lines, counted } : { lines, counted, changed, overRule };
}

export async function listCountRounds(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, paginationOpts: PaginationOptions) {
  await requireCountAccess(ctx, actor, branchId, 'canRead');
  const result = await ctx.db.query('stockCountSessions').withIndex('by_branchId_and_startedAt', q => q.eq('branchId', branchId))
    .order('desc').paginate(stockPage(paginationOpts));
  budgetPage(ctx, result.page);
  const page = await Promise.all(result.page.map(async session => ({
      _id: session._id, state: session.state, scope: session.scope, scopeLabel: await countScopeLabel(ctx, session),
      blind: session.blind, salesMode: session.salesMode, partial: session.partial ?? false, selfApproved: session.selfApproved ?? false,
      startedAt: session.startedAt, lastActivityAt: session.lastActivityAt, submittedAt: session.submittedAt,
      createdByLabel: session.createdByLabel, cancelReason: session.cancelReason,
      totals: { lines: session.totals.lines, counted: session.totals.counted },
  })));
  return { ...result, page };
}

export async function readCountHeader(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, sessionId: Id<'stockCountSessions'>) {
  const access = await requireCountAccess(ctx, actor, branchId, 'canRead');
  const session = await readCountSession(ctx, branchId, sessionId);
  const counter = isCounter(session, actor, access);
  const taking = session.state === 'counting' || session.state === 'recount';
  const closed = session.state === 'posting' || session.state === 'posted' || session.state === 'cancelled';
  return {
    _id: session._id, state: session.state, scope: session.scope, scopeLabel: await countScopeLabel(ctx, session),
    blind: session.blind, salesMode: session.salesMode, partial: session.partial ?? false, recountUnits: session.recountUnits,
    counters: session.counters ?? [], createdByLabel: session.createdByLabel, startedAt: session.startedAt,
    lastActivityAt: session.lastActivityAt, submittedAt: session.submittedAt, cancelReason: session.cancelReason,
    selfApproved: session.selfApproved ?? false, lineCapReached: session.totals.lines >= COUNT_LINE_CAP,
    totals: sheetTotals(session), revision: session.revision,
    permissions: {
      canCount: counter && taking,
      notCounter: access.canCount && !counter,
      canLead: access.canLead,
      canSend: taking && (counter || access.canLead),
      canCancel: access.canLead && !closed,
      canAddItems: access.canLead && session.state === 'counting' && session.scope.kind !== 'branch',
    },
  };
}

export async function readCountLines(ctx: QueryCtx, actor: StaffActor, args: {
  branchId: Id<'branches'>; sessionId: Id<'stockCountSessions'>; status?: Infer<typeof countLineStatus>; paginationOpts: PaginationOptions;
}) {
  await requireCountAccess(ctx, actor, args.branchId, 'canRead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  const result = await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_status', q => args.status
    ? q.eq('sessionId', session._id).eq('status', args.status) : q.eq('sessionId', session._id)).paginate(stockPage(args.paginationOpts));
  budgetPage(ctx, result.page);
  const page = await Promise.all(result.page.map(line => sheetLine(ctx, line, session.blind)));
  return { ...result, page };
}

/** Scan or type a code: the barcode copied onto the round's lines first, then the catalogue SKU. */
export async function findCountLine(ctx: QueryCtx, actor: StaffActor, args: {
  branchId: Id<'branches'>; sessionId: Id<'stockCountSessions'>; code: string;
}) {
  await requireCountAccess(ctx, actor, args.branchId, 'canRead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  const code = args.code.trim();
  if (!code || code.length > 100) stockError('INVALID_STOCK_TEXT', 'Enter a barcode or SKU of up to 100 characters.');
  const byBarcode = await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_barcode', q =>
    q.eq('sessionId', session._id).eq('barcode', code)).take(101));
  if (byBarcode.length) {
    const groups = new Map<Id<'productVariants'>, { variantId: Id<'productVariants'>; label: string; lineIds: Id<'stockCountLines'>[] }>();
    for (const line of byBarcode) {
      const group = groups.get(line.variantId) ?? { variantId: line.variantId, label: line.label, lineIds: [] };
      group.lineIds.push(line._id);
      groups.set(line.variantId, group);
    }
    const options = [...groups.values()];
    return options.length === 1 ? { kind: 'match' as const, ...options[0] } : { kind: 'choose' as const, options };
  }
  const variant = await findStockSku(ctx, code);
  if (!variant) return { kind: 'none' as const };
  const lines = await sessionLinesForVariant(ctx, session._id, variant._id);
  const label = lines[0]?.label ?? await itemLabel(ctx, variant);
  return lines.length
    ? { kind: 'match' as const, variantId: variant._id, label, lineIds: lines.map(line => line._id) }
    : { kind: 'notInCount' as const, variantId: variant._id, label };
}

export async function previewCountRound(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, scope: CountScopeInput) {
  await requireCountAccess(ctx, actor, branchId, 'canLead');
  const open = await readOpenSession(ctx, branchId);
  const openCount = open ? { sessionId: open._id, state: open.state, scopeLabel: await countScopeLabel(ctx, open) } : null;
  let estimate: number | null = null;
  let estimateCapped = false;
  let emptyBin = false;
  if (scope.kind === 'items') {
    estimate = new Set(scope.variantIds).size;
    estimateCapped = scope.variantIds.length > COUNT_ITEM_LIMIT;
  } else if (scope.kind === 'bin') {
    const positions = await stockRead(ctx, () => ctx.db.query('stockBinPositions').withIndex('by_branchId_and_binId', q =>
      q.eq('branchId', branchId).eq('binId', scope.binId)).take(101));
    estimate = Math.min(positions.length, 100);
    estimateCapped = positions.length > 100;
    emptyBin = positions.length === 0;
  } else if (scope.kind === 'category') {
    const products = await stockRead(ctx, () => ctx.db.query('products').withIndex('by_categoryId_and_status', q =>
      q.eq('categoryId', scope.categoryId).eq('status', 'active')).take(101));
    estimate = Math.min(products.length, 100);
    estimateCapped = products.length > 100;
  }
  return { openCount, estimate, estimateCapped, emptyBin };
}

// ── Saving counts ─────────────────────────────────────────────────────────

/** The live balance a line compares against, read in the saving mutation: lot, bin position or item. */
async function liveBalance(ctx: QueryCtx, line: Line) {
  if (line.binId) {
    const position = await stockRead(ctx, () => ctx.db.query('stockBinPositions').withIndex('by_branchId_and_variantId_and_binId_and_lotId', q =>
      q.eq('branchId', line.branchId).eq('variantId', line.variantId).eq('binId', line.binId!).eq('lotId', line.lotId)).unique());
    return position?.quantity ?? 0;
  }
  if (line.lotId) {
    const balance = await stockRead(ctx, () => ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q =>
      q.eq('branchId', line.branchId).eq('lotId', line.lotId!)).unique());
    return balance?.onHand ?? 0;
  }
  if (line.foundLot) return 0;
  return (await readStockLevel(ctx, line.branchId, line.variantId))?.onHand ?? 0;
}

async function conflictResult(ctx: QueryCtx, line: Line, clientKey: string) {
  const last = await stockRead(ctx, () => ctx.db.query('stockCountEntries').withIndex('by_lineId', q => q.eq('lineId', line._id)).order('desc').first());
  return {
    kind: 'conflict' as const, lineId: line._id, clientKey, revision: line.revision,
    theirs: { countedQty: line.countedQty ?? null, byLabel: last?.actorLabel ?? null, at: line.countedAt ?? null },
  };
}

export type CountSaveResult =
  | { kind: 'saved'; lineId: Id<'stockCountLines'>; clientKey: string; countedQty: number; revision: number }
  | Awaited<ReturnType<typeof conflictResult>>;

/**
 * Saves up to 50 counts. A replayed client key returns its stored result; a stale line comes back as
 * a conflict (their count, who, when) while the rest of the batch saves. Each saved line records the
 * live balance at this moment, so later sales are never overwritten when the round posts.
 */
export async function saveCountEntries(ctx: MutationCtx, actor: StaffActor, branchId: Id<'branches'>, sessionId: Id<'stockCountSessions'>, entries: CountEntryInput[]) {
  const access = await requireCountAccess(ctx, actor, branchId, 'canCount');
  const session = await readCountSession(ctx, branchId, sessionId);
  requireCounter(session, actor, access);
  requireTakingCounts(session);
  if (entries.length < 1 || entries.length > STOCK_LINE_LIMIT) stockError('INVALID_COUNT_ENTRIES', 'Save 1–50 counts at a time.');
  const totals = { ...session.totals };
  const results: CountSaveResult[] = [];
  const now = Date.now();
  let saved = 0;
  for (const entry of entries) {
    countQuantity(entry.quantity);
    if (!/^[A-Za-z0-9:_-]{1,100}$/.test(entry.clientKey)) stockError('INVALID_STOCK_KEY', 'Use a valid operation key.');
    const fingerprint = await sha256(JSON.stringify([entry.lineId, entry.quantity, entry.mode, entry.expectedRevision]));
    const prior = await stockRead(ctx, () => ctx.db.query('stockCountEntries').withIndex('by_sessionId_and_clientKey', q =>
      q.eq('sessionId', session._id).eq('clientKey', entry.clientKey)).unique());
    if (prior) {
      if (prior.fingerprint !== fingerprint) stockError('STOCK_KEY_CONFLICT', 'This operation key was already used for different details.');
      results.push({ kind: 'saved', lineId: prior.lineId, clientKey: entry.clientKey, countedQty: prior.countedQty, revision: prior.lineRevision });
      continue;
    }
    const line = await stockRead(ctx, () => ctx.db.get(entry.lineId));
    if (!line || line.sessionId !== session._id) stockError('COUNT_LINE_NOT_FOUND', 'This line is not in the count.');
    if (session.state === 'recount' && line.status !== 'recount' && !line.firstCount) {
      stockError('COUNT_LINE_LOCKED', 'Only the lines sent back can be counted now.');
    }
    if (line.revision !== entry.expectedRevision) {
      results.push(await conflictResult(ctx, line, entry.clientKey));
      continue;
    }
    const countedQty = countQuantity(entry.mode === 'add' ? (line.countedQty ?? 0) + entry.quantity : entry.quantity);
    const systemAtCount = await liveBalance(ctx, line);
    const diff = countedQty - systemAtCount;
    const changed = diff !== 0;
    const overRule = changed && Math.abs(diff) >= session.recountUnits;
    const wasCounted = line.status === 'counted';
    totals.counted += wasCounted ? 0 : 1;
    totals.changed += Number(changed) - Number(wasCounted && line.changed);
    totals.overRule += Number(overRule) - Number(wasCounted && line.overRule);
    const revision = line.revision + 1;
    reserveWrites(ctx, 2);
    await ctx.db.patch(line._id, { status: 'counted', countedQty, countedAt: now, systemAtCount, diff, changed, overRule, revision });
    await ctx.db.insert('stockCountEntries', {
      sessionId: session._id, lineId: line._id, actor: actor.tokenIdentifier, actorLabel: actor.email, staffGrantId: actor.grantId,
      quantity: entry.quantity, mode: entry.mode, clientKey: entry.clientKey, fingerprint, countedQty, lineRevision: revision,
      recountRound: line.recountRound, at: now,
    });
    results.push({ kind: 'saved', lineId: line._id, clientKey: entry.clientKey, countedQty, revision });
    saved++;
  }
  let revision = session.revision;
  if (saved) {
    revision++;
    await ctx.db.patch(session._id, { totals, lastActivityAt: now, revision });
  }
  return { results, revision };
}

/** Second counter on a line: add to theirs, replace it, or keep theirs (no write). */
export async function resolveCountLine(ctx: MutationCtx, actor: StaffActor, args: {
  branchId: Id<'branches'>; sessionId: Id<'stockCountSessions'>; lineId: Id<'stockCountLines'>;
  choice: 'add' | 'use' | 'keep'; quantity: number; expectedRevision: number; clientKey: string;
}) {
  if (args.choice !== 'keep') {
    const { results } = await saveCountEntries(ctx, actor, args.branchId, args.sessionId, [{
      lineId: args.lineId, quantity: args.quantity, mode: args.choice === 'add' ? 'add' : 'replace',
      clientKey: args.clientKey, expectedRevision: args.expectedRevision,
    }]);
    return results[0];
  }
  const access = await requireCountAccess(ctx, actor, args.branchId, 'canCount');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  requireCounter(session, actor, access);
  requireTakingCounts(session);
  const line = await stockRead(ctx, () => ctx.db.get(args.lineId));
  if (!line || line.sessionId !== session._id) stockError('COUNT_LINE_NOT_FOUND', 'This line is not in the count.');
  return { kind: 'kept' as const, lineId: line._id, clientKey: args.clientKey, countedQty: line.countedQty ?? null, revision: line.revision };
}

// ── Adding to a round ─────────────────────────────────────────────────────

async function inCountScope(ctx: QueryCtx, session: Session, variant: Doc<'productVariants'>) {
  if (session.scope.kind === 'branch') return true;
  if ((await sessionLinesForVariant(ctx, session._id, variant._id)).length) return true;
  if (session.scope.kind === 'items') return session.itemIds?.includes(variant._id) ?? false;
  if (session.scope.kind === 'category') {
    return (await stockRead(ctx, () => ctx.db.get(variant.productId)))?.categoryId === session.scope.categoryId;
  }
  return (await readBinPositions(ctx, { branchId: session.branchId, variantId: variant._id })).some(row => row.binId === session.scope.binId);
}

async function touchSession(ctx: MutationCtx, session: Session, addLines: number) {
  const revision = session.revision + 1;
  await ctx.db.patch(session._id, { totals: { ...session.totals, lines: session.totals.lines + addLines }, lastActivityAt: Date.now(), revision });
  return revision;
}

/** A lead adds an item to an Items, Bin or Category round; it takes its own snapshot now. */
export async function addItemToCount(ctx: MutationCtx, actor: StaffActor, args: {
  branchId: Id<'branches'>; sessionId: Id<'stockCountSessions'>; variantId: Id<'productVariants'>;
}) {
  await requireCountAccess(ctx, actor, args.branchId, 'canLead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  if (session.state !== 'counting') stockError('COUNT_NOT_COUNTING', 'This count isn’t taking counts now.');
  if (session.scope.kind === 'branch') stockError('COUNT_SCOPE_FIXED', 'A whole-branch count already lists every item.');
  const listed = await sessionLinesForVariant(ctx, session._id, args.variantId);
  if (listed.length) return { lineIds: listed.map(line => line._id) };
  const variant = await stockRead(ctx, () => ctx.db.get(args.variantId));
  if (!variant) stockError('STOCK_VARIANT_NOT_FOUND', 'This stock item no longer exists.');
  if (session.scope.kind === 'items' && (session.itemIds?.length ?? 0) >= COUNT_ITEM_LIMIT) {
    stockError('COUNT_ITEMS_LIMIT', 'You can count up to 500 items in one round. Start another round for the rest.');
  }
  if (session.totals.lines >= COUNT_LINE_CAP) stockError('COUNT_LINE_CAP', 'This count is full. Count the rest in another round.');
  const lineIds = await insertLines(ctx, await itemLines(ctx, session, variant));
  if (session.scope.kind === 'items') await ctx.db.patch(session._id, { itemIds: [...(session.itemIds ?? []), variant._id] });
  await touchSession(ctx, session, lineIds.length);
  return { lineIds };
}

/**
 * A counter found a lot the round doesn't list. Its code and expiry are fixed once added; it
 * becomes a real lot only when the round posts.
 */
export async function addFoundLotToCount(ctx: MutationCtx, actor: StaffActor, args: {
  branchId: Id<'branches'>; sessionId: Id<'stockCountSessions'>; variantId: Id<'productVariants'>; code: string; expiresAt: number;
}) {
  const access = await requireCountAccess(ctx, actor, args.branchId, 'canCount');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  requireCounter(session, actor, access);
  if (session.state !== 'counting') stockError('COUNT_NOT_COUNTING', 'This count isn’t taking counts now.');
  const variant = await stockRead(ctx, () => ctx.db.get(args.variantId));
  if (!variant) stockError('STOCK_VARIANT_NOT_FOUND', 'This stock item no longer exists.');
  if (!await inCountScope(ctx, session, variant)) stockError('COUNT_ITEM_NOT_IN_SCOPE', 'This item isn’t in this count.');
  if (!await readsTracking(ctx, variant._id)) stockError('STOCK_LOT_TRACKING_REQUIRED', 'This item isn’t counted by lot.');
  const code = lotText(args.code, 80, 'a lot code');
  if (code === legacyUnattributedLotCode) expansionError('INVALID_STOCK_LOT', 'Enter the lot code printed on the stock.');
  if (!Number.isSafeInteger(args.expiresAt) || args.expiresAt <= 0) expansionError('INVALID_LOT_EXPIRY', 'Enter a valid lot expiry date.');
  const listed = (await sessionLinesForVariant(ctx, session._id, variant._id)).find(line => line.foundLot?.code === code);
  if (listed) {
    if (listed.foundLot!.expiresAt !== args.expiresAt) expansionError('LOT_EXPIRY_CONFLICT', 'This lot code already has a different expiry.');
    return listed._id;
  }
  const lot = await stockRead(ctx, () => ctx.db.query('stockLots').withIndex('by_variantId_and_code', q =>
    q.eq('variantId', variant._id).eq('code', code)).unique());
  if (lot) {
    const balance = await stockRead(ctx, () => ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q =>
      q.eq('branchId', session.branchId).eq('lotId', lot._id)).unique());
    if (balance?.inStock) {
      stockError('COUNT_LOT_ALREADY_LISTED', `${code} is already a lot of this item. Count it in its row above.`, { code });
    }
    if (lot.expiresAt !== args.expiresAt) expansionError('LOT_EXPIRY_CONFLICT', 'This lot code already has a different expiry.');
  }
  if (session.totals.lines >= COUNT_LINE_CAP) stockError('COUNT_LINE_CAP', 'This count is full. Count the rest in another round.');
  const [lineId] = await insertLines(ctx, [{
    ...lineBase(session, variant, await itemLabel(ctx, variant)),
    foundLot: { code, expiresAt: args.expiresAt }, lotId: lot?._id, binId: session.scope.binId,
  }]);
  await touchSession(ctx, session, 1);
  return lineId;
}

/**
 * Items and lots that got stock after a whole-branch round started (receipt-like movements since
 * the start, never sales) and have no line yet join it as pending lines.
 */
async function addNewStockLines(ctx: MutationCtx, session: Session) {
  const seeds: LineSeed[] = [];
  const seen = new Set<string>();
  for (const kind of NEW_STOCK_KINDS) {
    const movements = await stockRead(ctx, () => ctx.db.query('stockMovements').withIndex('by_branch_and_kind_and_date', q =>
      q.eq('branchId', session.branchId).eq('kind', kind).gte('createdAt', session.startedAt)).take(NEW_STOCK_LIMIT));
    for (const movement of movements) {
      if (movement.delta <= 0) continue;
      const evidence = await readLotMovement(ctx, movement._id);
      const lotIds = evidence ? evidence.allocations.map(row => row.lotId) : [undefined];
      for (const lotId of lotIds) {
        const key = `${movement.variantId}:${lotId ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const listed = await sessionLinesForVariant(ctx, session._id, movement.variantId);
        if (listed.some(line => line.lotId === lotId)) continue;
        const variant = await stockRead(ctx, () => ctx.db.get(movement.variantId));
        if (!variant) continue;
        const base = { ...lineBase(session, variant, await itemLabel(ctx, variant)), addedAfterStart: true };
        if (lotId) {
          const balance = await stockRead(ctx, () => ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q =>
            q.eq('branchId', session.branchId).eq('lotId', lotId)).unique());
          if (balance?.inStock) seeds.push({ ...base, lotId, snapshotOnHand: balance.onHand, snapshotRevision: balance.revision ?? 0 });
        } else {
          const level = await readStockLevel(ctx, session.branchId, variant._id);
          seeds.push({ ...base, snapshotOnHand: level?.onHand ?? 0, snapshotRevision: level?.revision ?? 0 });
        }
      }
    }
  }
  return (await insertLines(ctx, seeds.slice(0, Math.max(0, COUNT_LINE_CAP - session.totals.lines)))).length;
}

// ── Send and cancel ───────────────────────────────────────────────────────

export async function sendCountRound(ctx: MutationCtx, actor: StaffActor, args: {
  branchId: Id<'branches'>; sessionId: Id<'stockCountSessions'>; asPartial?: boolean;
}) {
  const access = await requireCountAccess(ctx, actor, args.branchId, 'canCount');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  if (!access.canLead) requireCounter(session, actor, access);
  requireTakingCounts(session);
  const now = Date.now();
  if (session.state === 'recount') {
    const waiting = await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_status', q =>
      q.eq('sessionId', session._id).eq('status', 'recount')).first());
    if (waiting) stockError('COUNT_RECOUNT_PENDING', 'Count every line sent back first.');
    await ctx.db.patch(session._id, { state: 'review', submittedBy: actor.tokenIdentifier, submittedAt: now, lastActivityAt: now, revision: session.revision + 1 });
    await appendRecordHistory(ctx, { entityType: 'stockCount', entityId: session._id, actor: actor.email, kind: 'count_recount_sent' });
    return { kind: 'sent' as const };
  }
  if (session.totals.counted === 0) stockError('COUNT_NOTHING_COUNTED', 'Count at least one item before you send.');
  let partial: boolean | undefined;
  let totals = session.totals;
  if (session.scope.kind === 'branch') {
    const added = await addNewStockLines(ctx, session);
    totals = { ...totals, lines: totals.lines + added };
    if (added && !args.asPartial) {
      await ctx.db.patch(session._id, { totals, lastActivityAt: now, revision: session.revision + 1 });
      return { kind: 'newStock' as const, added };
    }
    if (!args.asPartial && (session.partial || totals.counted < totals.lines)) {
      stockError('COUNT_NOT_FINISHED', `Count all ${totals.lines} items, or send it as a partial count.`, { lines: totals.lines });
    }
    partial = args.asPartial === true || session.partial === true;
  }
  await ctx.db.patch(session._id, {
    state: 'review', partial, totals, submittedBy: actor.tokenIdentifier, submittedAt: now, lastActivityAt: now, revision: session.revision + 1,
  });
  await appendRecordHistory(ctx, {
    entityType: 'stockCount', entityId: session._id, actor: actor.email, kind: 'count_sent',
    after: { counted: totals.counted, lines: totals.lines, ...(partial === undefined ? {} : { partial }) },
  });
  return { kind: 'sent' as const };
}

export async function cancelCountRound(ctx: MutationCtx, actor: StaffActor, args: {
  branchId: Id<'branches'>; sessionId: Id<'stockCountSessions'>; reason: string;
}) {
  await requireCountAccess(ctx, actor, args.branchId, 'canLead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  if (session.state === 'cancelled') return null;
  if (session.state === 'posting' || session.state === 'posted') stockError('COUNT_NOT_CANCELLABLE', 'This count is already posting, so it can’t be cancelled.');
  const reason = args.reason.trim();
  if (!reason) stockError('COUNT_REASON_REQUIRED', 'Enter a reason to cancel this count.');
  if (reason.length > 500) stockError('COUNT_REASON_REQUIRED', 'Keep the reason within 500 characters.');
  const now = Date.now();
  await ctx.db.patch(session._id, {
    state: 'cancelled', open: false, cancelledBy: actor.tokenIdentifier, cancelledAt: now, cancelReason: reason,
    prepareCursor: undefined, lastActivityAt: now, revision: session.revision + 1,
  });
  await appendRecordHistory(ctx, {
    entityType: 'stockCount', entityId: session._id, actor: actor.email, kind: 'count_cancelled', reason, before: { state: session.state },
  });
  return null;
}

// ── Guard for the quick count and lot counts ──────────────────────────────

/**
 * While a round is open, quick counts and lot counts refuse its items so two counts never compete.
 * Sales, receipts, transfers and adjustments carry on.
 */
export async function refuseItemsInOpenCount(ctx: QueryCtx, branchId: Id<'branches'>, variantIds: Id<'productVariants'>[]) {
  const session = await readOpenSession(ctx, branchId);
  if (!session) return;
  for (const variantId of variantIds) {
    const inRound = session.scope.kind === 'branch' || session.itemIds?.includes(variantId) ||
      Boolean(await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId', q =>
        q.eq('sessionId', session._id).eq('variantId', variantId)).first()));
    if (!inRound) continue;
    const variant = await stockRead(ctx, () => ctx.db.get(variantId));
    const item = variant ? await itemLabel(ctx, variant) : 'This item';
    const scope = await countScopeLabel(ctx, session);
    stockError('stock_in_open_count', `${item} is in the open count at ${scope}. Count it there.`, { item, scope });
  }
}
