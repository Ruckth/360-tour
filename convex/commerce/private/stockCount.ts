import { ConvexError, type Infer } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readStockGrant, readStockPolicy, type StaffActor } from '../../auth/model';
import { appendRecordHistory } from '../../audit/model';
import { readBudget, reserveWrites } from '../../lib/readBudget';
import { sha256 } from '../../shared/displayTokens';
import type { countEntryMode, countLineStatus, countSalesMode, countScopeInput } from '../stockValidators';
import { readStockAccess } from './stockAccess';
import { expansionError, physicalLots, readBinPositions, readsTracking, stockText as lotText } from './stockAvailability';
import { findStockSku } from './stockCatalog';
import {
  changeTotals, COUNT_LINE_CAP, NEW_STOCK_SHOWN, countItemLabel, countLineBase, countLinesForItem, countPendingNewStock, firstCountLineForItem,
  insertCountLines, lineTotals, readOpenRoundMarker, removeOpenRoundMarker, type CountLineSeed,
} from './stockCountLines';
import { legacyUnattributedLotCode } from './stockExpansionLedger';
import { readStockLevel, stockError, stockRead } from './stockLedger';
import { STOCK_LINE_LIMIT, stockOperationKey, stockPage } from './stockOperations';
import type { PaginationOptions } from 'convex/server';

/** Absent branch rule: a line this many units off needs a recount or a reason. */
export const COUNT_RECOUNT_DEFAULT = 4;
export const COUNT_MAX_QUANTITY = 1_000_000;
export const COUNT_ITEM_LIMIT = 500;
export { COUNT_LINE_CAP };
/** Lines built per scheduled prepare run; one lot-tracked item can carry a run past it by its own lots. */
const PREPARE_LINES = 100;
/** Source rows (balances, variants, picked items, bin positions, variants of a category) examined per prepare run. */
const PREPARE_ROWS = 100;
/** Products of a category read per prepare run; their variants are read from the cursor in order. */
const PREPARE_PRODUCTS = 50;
const MAX_COUNTERS = 20;
/** Open rounds read across branches for the lot-tracking guard (at most one per branch). */
const MAX_OPEN_ROUNDS = 200;

type Session = Doc<'stockCountSessions'>;
type Line = Doc<'stockCountLines'>;
export type CountScopeInput = Infer<typeof countScopeInput>;
export type CountEntryInput = {
  lineId: Id<'stockCountLines'>; quantity: number; mode: Infer<typeof countEntryMode>; clientKey: string; expectedRevision: number;
  /** "Matches the system": the count is the line's live balance when the save lands (open rounds only). */
  matchSystem?: boolean;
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

/**
 * Who may read a round's history (recordChanges, entityType `stockCount`): the owner, or a stock role at its branch.
 * While the round is blind, a viewer who isn't a lead gets who did what and when, never the rows' payloads (how
 * many lines changed, say). Null: no such round, or no stock role there.
 */
export async function stockCountHistoryAccess(ctx: QueryCtx, actor: StaffActor, entityId: string | undefined) {
  const sessionId = entityId === undefined ? null : ctx.db.normalizeId('stockCountSessions', entityId);
  const session = sessionId === null ? null : await stockRead(ctx, () => ctx.db.get(sessionId));
  if (!session) return null;
  const access = await readCountAccess(ctx, actor, session.branchId);
  return access.canRead ? { payloads: access.canLead || !session.blind } : null;
}

/**
 * Any lead or receiver may count, unless the round names its counters: then only them. In a recount, leads and the
 * owner may always count, so a line sent back to someone who left never holds up the round.
 */
function isCounter(session: Session, actor: StaffActor, access: CountAccess) {
  if (session.state === 'recount' && access.canLead) return true;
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

/** Why one line of a batch takes no count now; the rest of the batch still saves. */
export type CountLineRefusal = {
  code: 'COUNT_LINE_NOT_FOUND' | 'COUNT_LINE_LOCKED' | 'COUNT_RECOUNT_NOT_YOURS' | 'COUNT_NOT_COUNTING' | 'COUNT_TOO_LARGE' | 'INVALID_COUNT_QUANTITY';
  message: string;
};

/**
 * A line new stock added, not sent back, while the round waits for review or a recount: counters keep editing it
 * until the lead approves the round or sends the line back, and each save replaces the count.
 */
function newStockEditable(session: Session, line: Line) {
  return line.addedAfterStart === true && line.status !== 'recount' && line.firstCount === undefined &&
    (session.state === 'review' || session.state === 'recount');
}

/**
 * A line takes a count while the round is counting; in a recount, only the lines sent back in this recount, and
 * only by their assignee or a lead. New-stock lines stay countable in review and recount (`newStockEditable`).
 * A round that takes no counts at all (preparing, posting, closed) throws instead.
 */
function lineRefusal(session: Session, line: Line, actor: StaffActor, access: CountAccess): CountLineRefusal | null {
  if (newStockEditable(session, line)) return null;
  if (session.state === 'review') return { code: 'COUNT_NOT_COUNTING', message: 'This count isn’t taking counts now.' };
  requireTakingCounts(session);
  if (session.state !== 'recount') return null;
  if (line.status !== 'recount' && (line.recountRound === 0 || line.recountRound !== session.recountRound)) {
    return { code: 'COUNT_LINE_LOCKED', message: 'Only the lines sent back can be counted now.' };
  }
  if (line.recountAssignee !== undefined && line.recountAssignee !== actor.grantId && !access.canLead) {
    return { code: 'COUNT_RECOUNT_NOT_YOURS', message: 'This line was sent back to another counter.' };
  }
  return null;
}

/**
 * Whether the viewer may type a count on this line now: the rule a save applies (`lineRefusal`), without reads,
 * so the sheet shows a box only where a save would land. Never a system number.
 */
function lineOpenTo(session: Session, line: Line, actor: StaffActor, access: CountAccess) {
  if (!access.canCount || !isCounter(session, actor, access)) return false;
  if (session.state !== 'counting' && session.state !== 'recount' && !newStockEditable(session, line)) return false;
  return lineRefusal(session, line, actor, access) === null;
}

/** A new-stock line never sent back: still countable in review (`newStockEditable`). */
async function hasCountableNewStock(ctx: QueryCtx, sessionId: Id<'stockCountSessions'>) {
  return (await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_addedAfterStart_and_recountRound', q =>
    q.eq('sessionId', sessionId).eq('addedAfterStart', true).eq('recountRound', 0)).first())) !== null;
}

/** The branch's open round (at most one). The stock ledger reads the round's marker instead. */
function readOpenCount(ctx: QueryCtx, branchId: Id<'branches'>) {
  return stockRead(ctx, () => ctx.db.query('stockCountSessions')
    .withIndex('by_branchId_and_open', q => q.eq('branchId', branchId).eq('open', true)).first());
}

export async function readCountSession(ctx: QueryCtx, branchId: Id<'branches'>, sessionId: Id<'stockCountSessions'>) {
  const session = await stockRead(ctx, () => ctx.db.get(sessionId));
  if (!session || session.branchId !== branchId) stockError('COUNT_NOT_FOUND', 'This count was not found in the selected branch.');
  return session;
}

function countQuantity(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) stockError('INVALID_COUNT_QUANTITY', 'Enter a whole number, 0 or more.');
  if (value > COUNT_MAX_QUANTITY) stockError('INVALID_COUNT_QUANTITY', TOO_LARGE);
  return value;
}
const TOO_LARGE = 'That number is too large.';

// ── Labels ────────────────────────────────────────────────────────────────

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

/**
 * The lines one item contributes, each with its own snapshot: one per lot in stock for a lot-tracked
 * item, otherwise one. In a bin round only that bin's positions count.
 */
async function itemLines(ctx: QueryCtx, session: Session, variant: Doc<'productVariants'>, level?: Doc<'stockLevels'> | null): Promise<CountLineSeed[]> {
  const base = countLineBase(session, variant, await countItemLabel(ctx, variant));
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

/** Drops lines the round already has: stock that arrived while it was preparing may have added them first. */
async function unlisted(ctx: QueryCtx, session: Session, seeds: CountLineSeed[]) {
  if (!seeds.length) return seeds;
  const listed = await countLinesForItem(ctx, session._id, seeds[0].variantId);
  return seeds.filter(seed => !listed.some(line => line.lotId === seed.lotId && line.binId === seed.binId));
}

/**
 * Where the next prepare run starts: a page cursor of the phase's source, how many rows of that page
 * are done and the last of them (`lastId`), and for a category the last variant read of the product in
 * progress (`lastId` is then that product).
 */
type PrepareStep = {
  phase: 'levels' | 'variants' | 'items' | 'bin' | 'category'; page: string | null; skip: number; lastId?: string; after?: number;
};
const PREPARE_PHASES: ReadonlySet<string> = new Set(['levels', 'variants', 'items', 'bin', 'category']);

function prepareStep(cursor: string, kind: Session['scope']['kind']): PrepareStep {
  if (!cursor) return { phase: kind === 'branch' ? 'levels' : kind, page: null, skip: 0 };
  const step = JSON.parse(cursor) as PrepareStep;
  if (!PREPARE_PHASES.has(step.phase) || !Number.isSafeInteger(step.skip)) stockError('COUNT_PREPARE_INVALID', 'This count’s preparing step is not valid.');
  return step;
}

/**
 * One prepare run's reads: lines for up to PREPARE_ROWS source rows, stopping once PREPARE_LINES lines
 * are built. Reads only, so a failure here leaves nothing half-written.
 */
async function readPreparePage(ctx: QueryCtx, session: Session, step: PrepareStep): Promise<{ seeds: CountLineSeed[]; next: PrepareStep | null }> {
  const seeds: CountLineSeed[] = [];
  const full = () => seeds.length >= PREPARE_LINES;
  const add = async (variant: Doc<'productVariants'> | null, level?: Doc<'stockLevels'>) => {
    if (variant) seeds.push(...await unlisted(ctx, session, await itemLines(ctx, session, variant, level)));
  };
  // A page read again may have shifted since the last run: a sale can move a row out of it or within it. Resume
  // after the last row done (or at the product in progress), never past the stored offset; the offset alone
  // only if that row is gone. Rows read twice are dropped by the line checks.
  const resume = (page: { _id: string }[]) => {
    const last = step.lastId === undefined ? -1 : page.findIndex(row => row._id === step.lastId);
    if (last < 0) return { index: step.skip, after: undefined };
    const index = Math.min(step.after === undefined ? last + 1 : last, step.skip);
    return { index, after: index === last ? step.after : undefined };
  };
  const rest = (page: { _id: string }[], done: boolean, continueCursor: string, index: number, after: PrepareStep | null): PrepareStep | null =>
    index < page.length ? { phase: step.phase, page: step.page, skip: index, lastId: page[index - 1]?._id }
      : done ? after : { phase: step.phase, page: continueCursor, skip: 0 };
  const pageOpts = { numItems: PREPARE_ROWS, cursor: step.page };
  const { branchId } = session;
  if (step.phase === 'levels') {
    // Every balance row at the branch: archived items with stock or a pending recount are counted too.
    const result = await ctx.db.query('stockLevels').withIndex('by_branchId_and_needsRecount', q => q.eq('branchId', branchId)).paginate(pageOpts);
    budgetPage(ctx, result.page);
    let { index } = resume(result.page);
    for (; index < result.page.length && !full(); index++) {
      const level = result.page[index];
      if (level.onHand !== 0 || level.needsRecount) await add(await stockRead(ctx, () => ctx.db.get(level.variantId)), level);
    }
    return { seeds, next: rest(result.page, result.isDone, result.continueCursor, index, { phase: 'variants', page: null, skip: 0 }) };
  }
  if (step.phase === 'variants') {
    const result = await ctx.db.query('productVariants').withIndex('by_active_product', q =>
      q.eq('status', 'active').lte('productStatus', 'active')).paginate(pageOpts);
    budgetPage(ctx, result.page);
    let { index } = resume(result.page);
    for (; index < result.page.length && !full(); index++) {
      const variant = result.page[index];
      const productStatus = variant.productStatus ?? (await stockRead(ctx, () => ctx.db.get(variant.productId)))?.status;
      // An item listed from its balance (or by stock that arrived) already has all its lines.
      if (productStatus === 'active' && !await firstCountLineForItem(ctx, session._id, variant._id)) seeds.push(...await itemLines(ctx, session, variant));
    }
    return { seeds, next: rest(result.page, result.isDone, result.continueCursor, index, null) };
  }
  if (step.phase === 'items') {
    const ids = session.itemIds ?? [];
    let index = step.skip;
    for (; index < ids.length && index < step.skip + PREPARE_ROWS && !full(); index++) {
      await add(await stockRead(ctx, () => ctx.db.get(ids[index])));
    }
    return { seeds, next: index < ids.length ? { ...step, skip: index } : null };
  }
  if (step.phase === 'bin') {
    const binId = session.scope.binId!;
    const result = await ctx.db.query('stockBinPositions').withIndex('by_branchId_and_binId', q =>
      q.eq('branchId', branchId).eq('binId', binId)).paginate(pageOpts);
    budgetPage(ctx, result.page);
    let { index } = resume(result.page);
    for (; index < result.page.length && !full(); index++) {
      const position = result.page[index];
      const variant = await stockRead(ctx, () => ctx.db.get(position.variantId));
      if (!variant) continue;
      seeds.push(...await unlisted(ctx, session, [{
        ...countLineBase(session, variant, await countItemLabel(ctx, variant)), binId, lotId: position.lotId, snapshotOnHand: position.quantity,
      }]));
    }
    return { seeds, next: rest(result.page, result.isDone, result.continueCursor, index, null) };
  }
  // Category: products page by page, and each product's variants in creation order, so a product
  // with many variants spreads over several runs.
  const result = await ctx.db.query('products').withIndex('by_categoryId_and_status', q =>
    q.eq('categoryId', session.scope.categoryId!).eq('status', 'active')).paginate({ numItems: PREPARE_PRODUCTS, cursor: step.page });
  budgetPage(ctx, result.page);
  let { index, after } = resume(result.page);
  let examined = 0;
  while (index < result.page.length && examined < PREPARE_ROWS && !full()) {
    const productId = result.page[index]._id;
    const want = PREPARE_ROWS - examined;
    const variants = await stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_productId', q => after === undefined
      ? q.eq('productId', productId) : q.eq('productId', productId).gt('_creationTime', after)).take(want));
    let stopped = false;
    for (const variant of variants) {
      if (full()) { stopped = true; break; }
      examined++;
      after = variant._creationTime;
      if (variant.status === 'active') await add(variant);
    }
    if (!stopped && variants.length < want) { index++; after = undefined; }
  }
  const lastId = after === undefined ? result.page[index - 1]?._id : result.page[index]?._id;
  const next: PrepareStep | null = index < result.page.length ? { phase: 'category', page: step.page, skip: index, lastId, after }
    : result.isDone ? null : { phase: 'category', page: result.continueCursor, skip: 0 };
  return { seeds, next };
}

function failureText(error: unknown) {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  const message = data && typeof data === 'object' && 'message' in data && typeof data.message === 'string' ? data.message
    : error instanceof Error ? error.message : '';
  return message.slice(0, 300) || 'Preparing this count stopped.';
}

/**
 * One scheduled run of a round in `preparing`: builds up to PREPARE_LINES lines from the cursor kept
 * on the round, then schedules the next run, or opens the round for counting. A run whose cursor is
 * not the round's current one does nothing, so a repeated run never adds lines twice. A run that
 * fails while reading records why on the round (`prepareError`) and stops; a lead retries or cancels.
 */
export async function prepareCountPage(ctx: MutationCtx, sessionId: Id<'stockCountSessions'>, cursor: string) {
  const session = await ctx.db.get(sessionId);
  if (!session || session.state !== 'preparing' || session.prepareError !== undefined || (session.prepareCursor ?? '') !== cursor) return null;
  let page: Awaited<ReturnType<typeof readPreparePage>>;
  try {
    page = await readPreparePage(ctx, session, prepareStep(cursor, session.scope.kind));
  } catch (error) {
    await ctx.db.patch(session._id, { prepareError: failureText(error) });
    return null;
  }
  const room = Math.max(0, COUNT_LINE_CAP - session.totals.lines);
  const capped = page.seeds.length > room;
  const totals = { ...session.totals, lines: session.totals.lines + (await insertCountLines(ctx, page.seeds.slice(0, room))).length };
  if (capped || page.next === null) {
    await ctx.db.patch(session._id, {
      state: 'counting', prepareCursor: undefined, totals, revision: session.revision + 1, ...(capped ? { partial: true } : {}),
    });
    return null;
  }
  const next = JSON.stringify(page.next);
  await ctx.db.patch(session._id, { prepareCursor: next, totals });
  await ctx.scheduler.runAfter(0, internal.commerce.stockCount.prepareCountPage, { sessionId, cursor: next });
  return null;
}

/** A lead restarts preparing from the round's cursor, after a failure or a run that never finished. */
export async function retryPreparingRound(ctx: MutationCtx, actor: StaffActor, args: { branchId: Id<'branches'>; sessionId: Id<'stockCountSessions'> }) {
  await requireCountAccess(ctx, actor, args.branchId, 'canLead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  if (session.state !== 'preparing') stockError('COUNT_NOT_PREPARING', 'This count is ready. Reload to see it.');
  if (session.prepareError !== undefined) await ctx.db.patch(session._id, { prepareError: undefined });
  // A second run with the same cursor finds it moved on and does nothing.
  await ctx.scheduler.runAfter(0, internal.commerce.stockCount.prepareCountPage, { sessionId: session._id, cursor: session.prepareCursor ?? '' });
  return null;
}

// ── Start ─────────────────────────────────────────────────────────────────

export async function validCounters(ctx: QueryCtx, branchId: Id<'branches'>, counters: Id<'staffGrants'>[] | undefined) {
  const unique = [...new Set(counters ?? [])];
  if (unique.length > MAX_COUNTERS) stockError('COUNT_COUNTERS_LIMIT', `Name at most ${MAX_COUNTERS} counters.`, { max: MAX_COUNTERS });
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
  /** 'pause': the till refuses the round's items until it is posted or cancelled. Fixed for the round's life. */
  salesMode?: Infer<typeof countSalesMode>;
}) {
  const { branchId, operationKey, ...payload } = args;
  const { branch } = await requireCountAccess(ctx, actor, branchId, 'canLead');
  const key = await stockOperationKey(ctx, actor, branchId, 'count_start', operationKey, payload);
  if (key.previous) return ctx.db.normalizeId('stockCountSessions', key.previous.resultId)!;
  if (await readOpenCount(ctx, branchId)) {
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
  const salesMode = args.salesMode ?? 'keep';
  const sessionId = await ctx.db.insert('stockCountSessions', {
    branchId, scope, itemIds, blind: args.blind ?? true, salesMode, state: 'preparing', open: true, counters,
    recountUnits: policy?.countRecountUnits ?? COUNT_RECOUNT_DEFAULT,
    createdBy: actor.tokenIdentifier, createdByLabel: actor.email, startedAt: now, lastActivityAt: now,
    totals: { lines: 0, counted: 0, changed: 0, overRule: 0 }, postedLines: 0, skippedLines: 0, revision: 0,
  });
  await ctx.db.insert('stockCountOpenRounds', {
    branchId, sessionId, scopeKind: scope.kind, binId: scope.binId, categoryId: scope.categoryId, acceptsNewStock: true, salesMode,
  });
  await appendRecordHistory(ctx, {
    entityType: 'stockCount', entityId: sessionId, actor: actor.email, kind: 'count_started',
    after: { scope: scope.kind, blind: args.blind ?? true, items: itemIds?.length, counters: counters?.length ?? 0, ...(salesMode === 'pause' ? { salesMode } : {}) },
  });
  await ctx.scheduler.runAfter(0, internal.commerce.stockCount.prepareCountPage, { sessionId, cursor: '' });
  await key.save('count', sessionId);
  return sessionId;
}

// ── Count sheet reads (never a system number while blind) ─────────────────

/**
 * A count-sheet line. System numbers are added only for an open (not blind) round, with `onHand`, the
 * line's balance now, while the round is open: a save measures against that, not the start snapshot.
 * Blind covers the count-sheet responses only: Balances and the lot panels still show on hand to anyone
 * who may read stock, as the spec scopes it.
 */
async function sheetLine(ctx: QueryCtx, line: Line, session: Session, viewer: { actor: StaffActor; access: CountAccess }) {
  const { blind } = session;
  const lot = line.lotId ? await stockRead(ctx, () => ctx.db.get(line.lotId!)) : null;
  const onHand = !blind && session.open ? await liveBalance(ctx, line) : undefined;
  return {
    _id: line._id, variantId: line.variantId, lotId: line.lotId, binId: line.binId, foundLot: line.foundLot,
    lotCode: lot?.code ?? line.foundLot?.code, lotExpiresAt: lot?.expiresAt ?? line.foundLot?.expiresAt,
    label: line.label, sku: line.sku, barcode: line.barcode, status: line.status,
    countedQty: line.countedQty, countedAt: line.countedAt, recountRound: line.recountRound, revision: line.revision,
    addedAfterStart: line.addedAfterStart, newStockPending: line.newStockPending, recountAssignee: line.recountAssignee,
    /** The viewer may count this line now (a recount: only the lines sent back to them, or to anyone). */
    canCount: lineOpenTo(session, line, viewer.actor, viewer.access),
    /** The line's current count was saved by the viewer: their own counts, for the waiting view. */
    countedByYou: line.status === 'counted' && line.countedByLabel === viewer.actor.email,
    ...(blind ? {} : {
      snapshotOnHand: line.snapshotOnHand, systemAtCount: line.systemAtCount, diff: line.diff, changed: line.changed, overRule: line.overRule,
      ...(onHand === undefined ? {} : { onHand }),
    }),
  };
}

/** Counts a paged read against the invocation's read budget, as the other stock lists do. */
export function budgetPage(ctx: QueryCtx, rows: unknown[]) {
  const budget = readBudget(ctx);
  budget.range();
  for (const row of rows) budget.document(row);
  budget.assert();
}

/**
 * The round's totals with its uncounted new-stock lines (`newStock`, counted up to NEW_STOCK_SHOWN + 1) in
 * `lines`: the round document holds a new-stock line from its first save, so the ledger never writes it.
 */
async function sheetTotals(ctx: QueryCtx, session: Session) {
  const newStock = await countPendingNewStock(ctx, session._id);
  const { counted, changed, overRule } = session.totals;
  const lines = session.totals.lines + newStock;
  return session.blind ? { lines, counted, newStock } : { lines, counted, newStock, changed, overRule };
}

export async function listCountRounds(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, paginationOpts: PaginationOptions) {
  await requireCountAccess(ctx, actor, branchId, 'canRead');
  const result = await ctx.db.query('stockCountSessions').withIndex('by_branchId_and_startedAt', q => q.eq('branchId', branchId))
    .order('desc').paginate(stockPage(paginationOpts));
  budgetPage(ctx, result.page);
  const page = await Promise.all(result.page.map(async session => {
    const newStock = session.open ? await countPendingNewStock(ctx, session._id) : 0;
    return {
      _id: session._id, state: session.state, scope: session.scope, scopeLabel: await countScopeLabel(ctx, session),
      blind: session.blind, salesMode: session.salesMode, partial: session.partial ?? false, selfApproved: session.selfApproved ?? false,
      startedAt: session.startedAt, lastActivityAt: session.lastActivityAt, submittedAt: session.submittedAt,
      createdByLabel: session.createdByLabel, cancelReason: session.cancelReason,
      totals: { lines: session.totals.lines + newStock, counted: session.totals.counted },
    };
  }));
  return { ...result, page };
}

/**
 * In a recount, the lines sent back that the viewer may count now (`lineOpenTo`). Every waiting line is from the
 * current recount (a recount is sent only once none wait), and one send-back holds at most STOCK_LINE_LIMIT lines,
 * so the bounded read sees them all. Null outside a recount.
 */
async function recountFor(ctx: QueryCtx, session: Session, actor: StaffActor, access: CountAccess) {
  if (session.state !== 'recount') return null;
  const waiting = await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_status', q =>
    q.eq('sessionId', session._id).eq('status', 'recount')).take(STOCK_LINE_LIMIT + 1));
  const open = waiting.slice(0, STOCK_LINE_LIMIT).filter(line => lineOpenTo(session, line, actor, access)).length;
  return { lines: open, atLeast: waiting.length > STOCK_LINE_LIMIT };
}

export async function readCountHeader(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, sessionId: Id<'stockCountSessions'>) {
  const access = await requireCountAccess(ctx, actor, branchId, 'canRead');
  const session = await readCountSession(ctx, branchId, sessionId);
  const counter = isCounter(session, actor, access);
  const taking = session.state === 'counting' || session.state === 'recount';
  const closed = session.state === 'posting' || session.state === 'posted' || session.state === 'cancelled';
  const totals = await sheetTotals(ctx, session);
  // Past the line cap a round can only be sent as partial.
  const partial = session.partial === true || totals.lines > COUNT_LINE_CAP;
  return {
    _id: session._id, state: session.state, scope: session.scope, scopeLabel: await countScopeLabel(ctx, session),
    blind: session.blind, salesMode: session.salesMode, partial, recountUnits: session.recountUnits,
    // The recount the lead last sent lines back in (0: none): only its lines take counts in a recount.
    recountRound: session.recountRound ?? 0,
    counters: session.counters ?? [], createdByLabel: session.createdByLabel, startedAt: session.startedAt,
    lastActivityAt: session.lastActivityAt, submittedAt: session.submittedAt, cancelReason: session.cancelReason,
    selfApproved: session.selfApproved ?? false, lineCapReached: totals.lines >= COUNT_LINE_CAP,
    prepareFailed: session.state === 'preparing' && session.prepareError !== undefined,
    totals, revision: session.revision,
    /** In a recount: the lines sent back that the viewer may count now. */
    recountForYou: await recountFor(ctx, session, actor, access),
    permissions: {
      // In review, counters still count the lines new stock added (a recount takes counts anyway).
      canCount: counter && (taking || (session.state === 'review' && await hasCountableNewStock(ctx, session._id))),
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
  /** Only the lines holding the viewer's own count (the status filter doesn't apply). */
  mine?: boolean;
}) {
  const access = await requireCountAccess(ctx, actor, args.branchId, 'canRead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  const lines = ctx.db.query('stockCountLines');
  const result = await (args.mine
    ? lines.withIndex('by_sessionId_and_countedByLabel', q => q.eq('sessionId', session._id).eq('countedByLabel', actor.email))
    : lines.withIndex('by_sessionId_and_status', q => args.status
      ? q.eq('sessionId', session._id).eq('status', args.status) : q.eq('sessionId', session._id))).paginate(stockPage(args.paginationOpts));
  budgetPage(ctx, result.page);
  const page = await Promise.all(result.page.map(line => sheetLine(ctx, line, session, { actor, access })));
  return { ...result, page };
}

/**
 * Every line of one item (each lot, found lots), wherever it sits in the sheet: a scan pins it, and the
 * lot screen counts from it. Bounded by the item's lot cap.
 */
export async function readCountItemLines(ctx: QueryCtx, actor: StaffActor, args: {
  branchId: Id<'branches'>; sessionId: Id<'stockCountSessions'>; variantId: Id<'productVariants'>;
}) {
  const access = await requireCountAccess(ctx, actor, args.branchId, 'canRead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  const lines = await countLinesForItem(ctx, session._id, args.variantId);
  return Promise.all(lines.map(line => sheetLine(ctx, line, session, { actor, access })));
}

/**
 * Scan or type a code: the barcode copied onto the round's lines first, then the catalogue SKU. A match
 * says whether the item is counted by lot (`lots`); the sheet reads its lines with `readCountItemLines`.
 */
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
    const groups = new Map<Id<'productVariants'>, { variantId: Id<'productVariants'>; label: string; lineIds: Id<'stockCountLines'>[]; lots: boolean }>();
    for (const line of byBarcode) {
      const group = groups.get(line.variantId) ?? { variantId: line.variantId, label: line.label, lineIds: [], lots: false };
      group.lineIds.push(line._id);
      group.lots ||= Boolean(line.lotId || line.foundLot);
      groups.set(line.variantId, group);
    }
    const options = [...groups.values()];
    return options.length === 1 ? { kind: 'match' as const, ...options[0] } : { kind: 'choose' as const, options };
  }
  const variant = await findStockSku(ctx, code);
  if (!variant) return { kind: 'none' as const };
  const lines = await countLinesForItem(ctx, session._id, variant._id);
  const label = lines[0]?.label ?? await countItemLabel(ctx, variant);
  return lines.length
    ? { kind: 'match' as const, variantId: variant._id, label, lineIds: lines.map(line => line._id), lots: lines.some(line => Boolean(line.lotId || line.foundLot)) }
    : { kind: 'notInCount' as const, variantId: variant._id, label };
}

export async function previewCountRound(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, scope: CountScopeInput) {
  await requireCountAccess(ctx, actor, branchId, 'canLead');
  const open = await readOpenCount(ctx, branchId);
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

/** Bins read for the start sheet (a branch has at most 32). */
const START_BINS = 32;
/** Stock grants read for the counter picker; the same bound as the approver check. */
const START_GRANTS = 200;
/** Owner rows read for the counter picker. */
const START_OWNERS = 20;

/**
 * What the start sheet offers a lead: the branch's bins, and the staff who may be named counters as
 * `validCounters` accepts them: the owner, and bound staff assigned to the branch with the lead or
 * receiver role.
 */
export async function readCountStartOptions(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>) {
  await requireCountAccess(ctx, actor, branchId, 'canLead');
  const [bins, grants, owners] = await Promise.all([
    stockRead(ctx, () => ctx.db.query('stockBins').withIndex('by_branchId_and_normalizedName', q => q.eq('branchId', branchId)).take(START_BINS)),
    stockRead(ctx, () => ctx.db.query('stockGrants').withIndex('by_branch_staff', q => q.eq('branchId', branchId)).take(START_GRANTS)),
    stockRead(ctx, () => ctx.db.query('staffGrants').withIndex('by_role', q => q.eq('role', 'owner')).take(START_OWNERS)),
  ]);
  const eligible = grants.filter(grant => grant.roles.lead || grant.roles.receiver);
  const staff = await Promise.all(eligible.map(grant => stockRead(ctx, () => ctx.db.get(grant.staffGrantId))));
  const counters = new Map<Id<'staffGrants'>, string>();
  for (const row of [...owners, ...staff]) {
    if (row?.tokenIdentifier && (row.role === 'owner' || row.branchIds.includes(branchId))) counters.set(row._id, row.displayName ?? row.email);
  }
  return {
    bins: bins.map(bin => ({ binId: bin._id, name: bin.name })),
    counters: [...counters].map(([staffGrantId, label]) => ({ staffGrantId, label })).sort((a, b) => a.label.localeCompare(b.label)),
    /** The leads a paused till names, for the sheet's "What the cashier sees". */
    leads: await countLeadNames(ctx, branchId),
  };
}

// ── Saving counts ─────────────────────────────────────────────────────────

/** The live balance a line compares against, read in the saving mutation: lot, bin position or item. */
async function liveBalance(ctx: QueryCtx, line: Pick<Line, 'branchId' | 'variantId' | 'binId' | 'lotId' | 'foundLot'>) {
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
  | Awaited<ReturnType<typeof conflictResult>>
  | ({ kind: 'refused'; lineId: Id<'stockCountLines'>; clientKey: string } & CountLineRefusal);

/**
 * Saves up to 50 counts. A replayed client key returns its stored result; a stale line comes back as
 * a conflict (their count, who, when), and a line that takes no count now as `refused` (code, message),
 * while the rest of the batch saves. Problems with the whole call (access, the round, a bad entry) throw.
 * Each saved line records the live balance at this moment, so later sales are never overwritten when the
 * round posts; "matches the system" saves that balance as the count.
 */
export async function saveCountEntries(ctx: MutationCtx, actor: StaffActor, branchId: Id<'branches'>, sessionId: Id<'stockCountSessions'>, entries: CountEntryInput[]) {
  const access = await requireCountAccess(ctx, actor, branchId, 'canCount');
  const session = await readCountSession(ctx, branchId, sessionId);
  requireCounter(session, actor, access);
  if (entries.length < 1 || entries.length > STOCK_LINE_LIMIT) stockError('INVALID_COUNT_ENTRIES', 'Save 1–50 counts at a time.');
  let totals = { ...session.totals };
  const results: CountSaveResult[] = [];
  const now = Date.now();
  let saved = 0;
  for (const entry of entries) {
    countQuantity(entry.quantity);
    if (!/^[A-Za-z0-9:_-]{1,100}$/.test(entry.clientKey)) stockError('INVALID_STOCK_KEY', 'Use a valid operation key.');
    if (entry.matchSystem && entry.mode !== 'replace') stockError('INVALID_COUNT_ENTRIES', 'Save “matches the system” as a count, not an addition.');
    if (entry.matchSystem && session.blind) stockError('COUNT_BLIND', 'This count is blind. Enter what you count.');
    const matchSystem = entry.matchSystem === true;
    const fingerprint = await sha256(JSON.stringify([entry.lineId, entry.quantity, entry.mode, entry.expectedRevision, matchSystem]));
    // Keys belong to one counter. A replay returns the stored result, even after the round was sent.
    const prior = await stockRead(ctx, () => ctx.db.query('stockCountEntries').withIndex('by_sessionId_and_actor_and_clientKey', q =>
      q.eq('sessionId', session._id).eq('actor', actor.tokenIdentifier).eq('clientKey', entry.clientKey)).unique());
    if (prior) {
      if (prior.fingerprint !== fingerprint) stockError('STOCK_KEY_CONFLICT', 'This operation key was already used for different details.');
      results.push({ kind: 'saved', lineId: prior.lineId, clientKey: entry.clientKey, countedQty: prior.countedQty, revision: prior.lineRevision });
      continue;
    }
    const refuse = (refusal: CountLineRefusal) => results.push({ kind: 'refused', lineId: entry.lineId, clientKey: entry.clientKey, ...refusal });
    const line = await stockRead(ctx, () => ctx.db.get(entry.lineId));
    if (!line || line.sessionId !== session._id) {
      refuse({ code: 'COUNT_LINE_NOT_FOUND', message: 'This line is not in the count.' });
      continue;
    }
    const refusal = lineRefusal(session, line, actor, access);
    if (refusal) {
      refuse(refusal);
      continue;
    }
    if (line.revision !== entry.expectedRevision) {
      results.push(await conflictResult(ctx, line, entry.clientKey));
      continue;
    }
    const systemAtCount = await liveBalance(ctx, line);
    // A new-stock line still editable in review or a recount: each save replaces the count, even an addition.
    const add = entry.mode === 'add' && !newStockEditable(session, line);
    const countedQty = matchSystem ? systemAtCount : add ? (line.countedQty ?? 0) + entry.quantity : entry.quantity;
    // An addition past the cap, or "matches the system" where stock is below 0, takes no count.
    if (countedQty > COUNT_MAX_QUANTITY) {
      refuse({ code: 'COUNT_TOO_LARGE', message: TOO_LARGE });
      continue;
    }
    if (countedQty < 0) {
      refuse({ code: 'INVALID_COUNT_QUANTITY', message: 'Stock here is below 0. Enter what you count.' });
      continue;
    }
    const diff = countedQty - systemAtCount;
    const changed = diff !== 0;
    const overRule = changed && Math.abs(diff) >= session.recountUnits;
    // A new-stock line joins the round's lines at its first save, whatever its status.
    totals.lines += Number(line.newStockPending === true);
    // A new count drops the line's reason: a lead gives one for the number now on the line.
    totals = changeTotals(totals, lineTotals(line), lineTotals({ status: 'counted', changed, overRule, diff, reasonCode: undefined }));
    const revision = line.revision + 1;
    reserveWrites(ctx, 2);
    await ctx.db.patch(line._id, {
      status: 'counted', countedQty, countedAt: now, countedByLabel: actor.email, systemAtCount, diff, changed, overRule, revision,
      reasonCode: undefined, note: undefined, newStockPending: undefined,
    });
    await ctx.db.insert('stockCountEntries', {
      sessionId: session._id, lineId: line._id, actor: actor.tokenIdentifier, actorLabel: actor.email, staffGrantId: actor.grantId,
      quantity: matchSystem ? countedQty : entry.quantity, mode: entry.mode, clientKey: entry.clientKey, fingerprint, countedQty, lineRevision: revision,
      recountRound: line.recountRound, at: now, ...(matchSystem ? { matchSystem } : {}),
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
  if ((await countLinesForItem(ctx, session._id, variant._id)).length) return true;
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
  const listed = await countLinesForItem(ctx, session._id, args.variantId);
  if (listed.length) return { lineIds: listed.map(line => line._id) };
  const variant = await stockRead(ctx, () => ctx.db.get(args.variantId));
  if (!variant) stockError('STOCK_VARIANT_NOT_FOUND', 'This stock item no longer exists.');
  if (session.scope.kind === 'items' && (session.itemIds?.length ?? 0) >= COUNT_ITEM_LIMIT) {
    stockError('COUNT_ITEMS_LIMIT', 'You can count up to 500 items in one round. Start another round for the rest.');
  }
  const seeds = await itemLines(ctx, session, variant);
  if (!seeds.length) {
    const item = await countItemLabel(ctx, variant);
    stockError('COUNT_ITEM_NO_LOTS', `${item} has no lots in stock here. Add the lot you find as a found lot.`, { item });
  }
  // Every line the item brings must fit: an item is never half added.
  if (session.totals.lines + seeds.length > COUNT_LINE_CAP) stockError('COUNT_LINE_CAP', 'This count is full. Count the rest in another round.');
  const lineIds = await insertCountLines(ctx, seeds);
  if (session.scope.kind === 'items') await ctx.db.patch(session._id, { itemIds: [...(session.itemIds ?? []), variant._id] });
  await touchSession(ctx, session, lineIds.length);
  return { lineIds };
}

/**
 * A counter found a lot the round doesn't list. A new code is fixed once added and becomes a real lot
 * only when the round posts. A code that is already a lot of the item gets a line for that lot: its
 * bin position in a Bin round, or its balance here (found again, or received after a partial round
 * started). A lot the round already lists is counted in its own row. Leads may add a found lot of an
 * item outside a partial round's scope, as they may add items.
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
  if (!access.canLead && !await inCountScope(ctx, session, variant)) stockError('COUNT_ITEM_NOT_IN_SCOPE', 'This item isn’t in this count.');
  if (!await readsTracking(ctx, variant._id)) stockError('STOCK_LOT_TRACKING_REQUIRED', 'This item isn’t counted by lot.');
  const code = lotText(args.code, 80, 'a lot code');
  if (code === legacyUnattributedLotCode) expansionError('INVALID_STOCK_LOT', 'Enter the lot code printed on the stock.');
  if (!Number.isSafeInteger(args.expiresAt) || args.expiresAt <= 0) expansionError('INVALID_LOT_EXPIRY', 'Enter a valid lot expiry date.');
  const listed = await countLinesForItem(ctx, session._id, variant._id);
  const same = listed.find(line => line.foundLot?.code === code);
  if (same) {
    if (same.foundLot!.expiresAt !== args.expiresAt) expansionError('LOT_EXPIRY_CONFLICT', 'This lot code already has a different expiry.');
    return same._id;
  }
  const lot = await stockRead(ctx, () => ctx.db.query('stockLots').withIndex('by_variantId_and_code', q =>
    q.eq('variantId', variant._id).eq('code', code)).unique());
  if (lot && listed.some(line => line.lotId === lot._id)) {
    stockError('COUNT_LOT_ALREADY_LISTED', `${code} is already a lot of this item. Count it in its row above.`, { code });
  }
  if (lot && lot.expiresAt !== args.expiresAt) expansionError('LOT_EXPIRY_CONFLICT', 'This lot code already has a different expiry.');
  if (session.totals.lines >= COUNT_LINE_CAP) stockError('COUNT_LINE_CAP', 'This count is full. Count the rest in another round.');
  const balance = lot ? await stockRead(ctx, () => ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q =>
    q.eq('branchId', session.branchId).eq('lotId', lot._id)).unique()) : null;
  const seed: CountLineSeed = {
    ...countLineBase(session, variant, await countItemLabel(ctx, variant)), lotId: lot?._id, binId: session.scope.binId,
    ...(balance?.inStock ? { snapshotRevision: balance.revision ?? 0 } : { foundLot: { code, expiresAt: args.expiresAt } }),
  };
  const [lineId] = await insertCountLines(ctx, [{ ...seed, snapshotOnHand: await liveBalance(ctx, seed) }]);
  await touchSession(ctx, session, 1);
  return lineId;
}

// ── Send and cancel ───────────────────────────────────────────────────────

/**
 * Sends a round for review. A whole-branch round sent in full needs every line counted, including
 * lines that stock arriving after the start added; sent as partial, uncounted items stay as they are.
 * A round cut at the line cap stays partial.
 */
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
  const { totals } = session;
  if (totals.counted === 0) stockError('COUNT_NOTHING_COUNTED', 'Count at least one item before you send.');
  let partial = session.partial;
  if (session.scope.kind === 'branch') {
    const newStock = await countPendingNewStock(ctx, session._id);
    // Past the line cap a round is partial: review and posting take at most that many lines.
    const capped = totals.lines + newStock > COUNT_LINE_CAP;
    if (!args.asPartial) {
      if (newStock) {
        const items = newStock > NEW_STOCK_SHOWN ? `More than ${NEW_STOCK_SHOWN} items` : newStock === 1 ? '1 item' : `${newStock} items`;
        stockError('COUNT_NEW_STOCK', `${items} got stock after the count started. Count them, or send it as a partial count.`, { items: newStock });
      }
      if (session.partial || capped || totals.counted < totals.lines) {
        stockError('COUNT_NOT_FINISHED', `Count all ${totals.lines} items, or send it as a partial count.`, { lines: totals.lines });
      }
    }
    partial = args.asPartial === true || session.partial === true || capped;
  }
  await ctx.db.patch(session._id, {
    state: 'review', partial, submittedBy: actor.tokenIdentifier, submittedAt: now, lastActivityAt: now, revision: session.revision + 1,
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
  await removeOpenRoundMarker(ctx, session._id);
  await appendRecordHistory(ctx, {
    entityType: 'stockCount', entityId: session._id, actor: actor.email, kind: 'count_cancelled', reason, before: { state: session.state },
  });
  return null;
}

// ── Guard for the quick count, lot counts and lot tracking ───────────────

/** Whether a round holds the item: its scope, its picked items, a line, or while still preparing, its bin or category. */
async function roundHoldsItem(ctx: QueryCtx, session: Session, variantId: Id<'productVariants'>) {
  if (session.scope.kind === 'branch' || session.itemIds?.includes(variantId)) return true;
  if (await firstCountLineForItem(ctx, session._id, variantId)) return true;
  if (session.state !== 'preparing') return false;
  if (session.scope.kind === 'bin') {
    return (await readBinPositions(ctx, { branchId: session.branchId, variantId })).some(row => row.binId === session.scope.binId);
  }
  if (session.scope.kind === 'category') {
    const variant = await stockRead(ctx, () => ctx.db.get(variantId));
    const product = variant ? await stockRead(ctx, () => ctx.db.get(variant.productId)) : null;
    return product?.categoryId === session.scope.categoryId;
  }
  return false;
}

async function refuseItemsInRound(ctx: QueryCtx, session: Session, variantIds: Id<'productVariants'>[]) {
  for (const variantId of variantIds) {
    if (!await roundHoldsItem(ctx, session, variantId)) continue;
    const variant = await stockRead(ctx, () => ctx.db.get(variantId));
    const item = variant ? await countItemLabel(ctx, variant) : 'This item';
    const scope = await countScopeLabel(ctx, session);
    stockError('stock_in_open_count', `${item} is in the open count at ${scope}. Count it there.`, { item, scope });
  }
}

/**
 * While a round is open, quick counts and lot counts refuse its items so two counts never compete.
 * Sales, receipts, transfers and adjustments carry on.
 */
export async function refuseItemsInOpenCount(ctx: QueryCtx, branchId: Id<'branches'>, variantIds: Id<'productVariants'>[]) {
  const session = await readOpenCount(ctx, branchId);
  if (session) await refuseItemsInRound(ctx, session, variantIds);
}

/** Lot tracking changes an item at every branch, so it waits for every open round that holds the item. */
export async function refuseItemInAnyOpenCount(ctx: QueryCtx, variantId: Id<'productVariants'>) {
  const sessions = await stockRead(ctx, () => ctx.db.query('stockCountSessions').withIndex('by_open', q => q.eq('open', true)).take(MAX_OPEN_ROUNDS));
  for (const session of sessions) await refuseItemsInRound(ctx, session, [variantId]);
}

// ── Pause sales ───────────────────────────────────────────────────────────

/** Stock grants read for the leads a paused till names; past these the till says "Ask a stock lead". */
const PAUSE_GRANTS = 50;
/** A paused till names at most this many leads. */
const PAUSE_LEADS = 2;

/**
 * Up to two active stock leads at the branch, by name: bound staff who are the owner or assigned to the branch,
 * as the go-live lead check counts them. Empty when the branch has none.
 */
async function countLeadNames(ctx: QueryCtx, branchId: Id<'branches'>) {
  const grants = await stockRead(ctx, () => ctx.db.query('stockGrants').withIndex('by_branch_staff', q => q.eq('branchId', branchId)).take(PAUSE_GRANTS));
  const names: string[] = [];
  for (const grant of grants) {
    if (names.length === PAUSE_LEADS) break;
    if (!grant.roles.lead) continue;
    const staff = await stockRead(ctx, () => ctx.db.get(grant.staffGrantId));
    if (staff?.tokenIdentifier && (staff.role === 'owner' || staff.branchIds.includes(branchId))) names.push(staff.displayName || staff.email);
  }
  return names;
}

/** What a till's refusal names for a paused item: where the count is and whom to ask. */
export type CountPause = { scope: string; leads: string[] };

/** The scope and leads of each paused round, read once per invocation however many items it pauses. */
const pauseNames = new WeakMap<object, Map<Id<'stockCountSessions'>, Promise<CountPause>>>();

/**
 * Pause sales: whether an open round at the branch pauses this item, so the till refuses it until the round is
 * posted or cancelled. Reads the branch's open-round marker and stops there unless the round pauses sales; then a
 * whole-branch round pauses every item, any other only the items it has a line for (one indexed read). The round
 * document, which every count save writes, is never read. A round still preparing takes no counts yet, so an item
 * whose line isn't built still sells until counting starts. The scope and leads are read once per invocation.
 */
export async function readCountPause(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>): Promise<CountPause | null> {
  const marker = await readOpenRoundMarker(ctx, branchId);
  if (marker?.salesMode !== 'pause') return null;
  if (marker.scopeKind !== 'branch' && !await firstCountLineForItem(ctx, marker.sessionId, variantId)) return null;
  const rounds = pauseNames.get(ctx) ?? new Map<Id<'stockCountSessions'>, Promise<CountPause>>();
  pauseNames.set(ctx, rounds);
  let names = rounds.get(marker.sessionId);
  if (!names) {
    const scope = { kind: marker.scopeKind, binId: marker.binId, categoryId: marker.categoryId };
    names = Promise.all([countScopeLabel(ctx, { branchId, scope }), countLeadNames(ctx, branchId)]).then(([label, leads]) => ({ scope: label, leads }));
    rounds.set(marker.sessionId, names);
  }
  return await names;
}
