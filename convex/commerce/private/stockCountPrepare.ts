import { ConvexError } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { budgetPage } from '../../lib/readBudget';
import { physicalLots, readBinPositions, readsTracking, stockItemLabel } from './stockAvailability';
import {
  COUNT_LINE_CAP, countLineBase, countLinesForItem, firstCountLineForItem, insertCountLines, type CountLineSeed,
} from './stockCountLines';
import { readStockLevel, stockError, stockRead } from './stockLedger';

/** Lines built per scheduled prepare run; one lot-tracked item can carry a run past it by its own lots. */
const PREPARE_LINES = 100;
/** Source rows (balances, variants, picked items, bin positions, variants of a category) examined per prepare run. */
const PREPARE_ROWS = 100;
/** Products of a category read per prepare run; their variants are read from the cursor in order. */
const PREPARE_PRODUCTS = 50;

type Session = Doc<'stockCountSessions'>;

// ── Building lines ────────────────────────────────────────────────────────

/**
 * The lines one item contributes, each with its own snapshot: one per lot in stock for a lot-tracked
 * item, otherwise one. In a bin round only that bin's positions count.
 */
export async function itemLines(ctx: QueryCtx, session: Session, variant: Doc<'productVariants'>, level?: Doc<'stockLevels'> | null): Promise<CountLineSeed[]> {
  const base = countLineBase(session, variant, await stockItemLabel(ctx, variant));
  const tracked = Boolean(await readsTracking(ctx, variant._id));
  const scope = { branchId: session.branchId, variantId: variant._id };
  const binId = session.scope.binId;
  if (binId) {
    const positions = (await readBinPositions(ctx, scope)).filter(row => row.binId === binId && Boolean(row.lotId) === tracked);
    if (tracked) return positions.map(row => ({ ...base, lotId: row.lotId, binId, snapshotOnHand: row.quantity }));
    return [{ ...base, binId, snapshotOnHand: positions[0]?.quantity ?? 0 }];
  }
  if (tracked) {
    return (await physicalLots(ctx, scope)).map(row => ({ ...base, lotId: row.lotId, snapshotOnHand: row.onHand }));
  }
  const balance = level === undefined ? await readStockLevel(ctx, session.branchId, variant._id) : level;
  return [{ ...base, snapshotOnHand: balance?.onHand ?? 0 }];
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
    budgetPage(ctx, result);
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
    budgetPage(ctx, result);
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
    budgetPage(ctx, result);
    let { index } = resume(result.page);
    for (; index < result.page.length && !full(); index++) {
      const position = result.page[index];
      const variant = await stockRead(ctx, () => ctx.db.get(position.variantId));
      if (!variant) continue;
      seeds.push(...await unlisted(ctx, session, [{
        ...countLineBase(session, variant, await stockItemLabel(ctx, variant)), binId, lotId: position.lotId, snapshotOnHand: position.quantity,
      }]));
    }
    return { seeds, next: rest(result.page, result.isDone, result.continueCursor, index, null) };
  }
  // Category: products page by page, and each product's variants in creation order, so a product
  // with many variants spreads over several runs.
  const result = await ctx.db.query('products').withIndex('by_categoryId_and_status', q =>
    q.eq('categoryId', session.scope.categoryId!).eq('status', 'active')).paginate({ numItems: PREPARE_PRODUCTS, cursor: step.page });
  budgetPage(ctx, result);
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
