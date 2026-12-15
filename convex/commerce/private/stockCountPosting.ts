import { ConvexError } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { readStockPolicy } from '../../auth/model';
import { appendRecordHistory } from '../../audit/model';
import { readBudget } from '../../lib/readBudget';
import { expansionRead, maxActiveLots, maxBinPositions, physicalLots, readBinPositions, readsTracking, stockAvailability } from './stockAvailability';
import { moveBinStock } from './stockBins';
import { budgetPage } from './stockCount';
import { countLinesForItem, removeOpenRoundMarker, roundIsPartial } from './stockCountLines';
import { readStockLevel, stockRead, writeStockMovement } from './stockLedger';

/**
 * Posting an approved stocktake: scheduled pages of up to POST_PAGE lines, each line one `count` movement
 * (source key `count:<round>:<line>`) for the difference fixed at approval. Every line is checked with reads
 * before anything is written; a line the ledger would refuse is skipped with its reason, and a lot that would
 * go below 0 is clamped at 0 and marked for a recount. A line posts once: `frozenDelta` marks it handled, and
 * a page whose cursor is no longer the round's does nothing.
 */

type Session = Doc<'stockCountSessions'>;
type Line = Doc<'stockCountLines'>;
type Level = Doc<'stockLevels'> | null;

const POST_PAGE = 50;
/** A page stops early past these reads (items with many lots, holds or bins) and runs again from the same cursor. */
const POST_READ_STOP = { documents: 8_000, ranges: 1_000, bytes: 4 * 1024 * 1024 };
/** Clamps that leave the item for a recount. */
const CLAMPS = new Set(['lot_below_zero', 'held_below_zero']);

type Plan = {
  delta: number; note?: string; tracking: boolean;
  lotId?: Id<'stockLots'>; lotReceipt?: { code: string; expiresAt: number };
  /** Units moved to Unassigned before a negative line posts: the counted bin first, then other bins as needed. */
  binMoves: { from: Id<'stockBins'>; quantity: number }[];
  /** A Bin round's positive line: the units it adds go into the counted bin after posting. */
  binIn?: Id<'stockBins'>;
};

function skipCode(error: unknown) {
  if (!(error instanceof ConvexError)) throw error;
  const code = (error.data as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code.toLowerCase() : 'not_posted';
}

const lotByCode = (ctx: MutationCtx, variantId: Id<'productVariants'>, code: string) =>
  expansionRead(ctx, () => ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', variantId).eq('code', code)).unique());

/** Reads only. Returns what the line will post, or `{ skip }` when the ledger would refuse it. */
async function planLine(ctx: MutationCtx, line: Line, level: Level): Promise<Plan | { skip: string }> {
  const scope = { branchId: line.branchId, variantId: line.variantId };
  const [variant, tracked] = await Promise.all([stockRead(ctx, () => ctx.db.get(line.variantId)), readsTracking(ctx, line.variantId)]);
  if (!variant) return { skip: 'item_missing' };
  const tracking = Boolean(tracked);
  const lotLine = line.lotId !== undefined || line.foundLot !== undefined;
  const diff = line.diff ?? 0;
  const mismatch = tracking ? 'tracking_changed' : 'not_tracked';
  // A matched line has nothing to post; it can only clear Needs recount, never after tracking changed.
  if (diff === 0) return { delta: 0, tracking, binMoves: [], note: tracking !== lotLine ? mismatch : undefined };
  if (tracking !== lotLine) return { skip: mismatch };

  const onHand = level?.onHand ?? 0;
  const positions = await readBinPositions(ctx, scope);
  const availability = await stockAvailability(ctx, scope, onHand, Date.now(), tracking, positions);
  let delta = diff;
  let note: string | undefined;
  let lotId = line.lotId;
  let lotReceipt: Plan['lotReceipt'];
  if (tracking && !lotId) {
    // A found lot nobody received meanwhile: posting creates it. Its code may have been taken with another expiry.
    const found = line.foundLot!;
    const existing = await lotByCode(ctx, line.variantId, found.code);
    if (existing && existing.expiresAt !== found.expiresAt) return { skip: 'lot_code_taken' };
    lotId = existing?._id;
    if (!lotId) lotReceipt = found;
  }
  const lot = lotId ? availability.lots.find(row => row.lotId === lotId) : undefined;
  if (tracking && delta < 0 && (lot?.onHand ?? 0) + delta < 0) {
    delta = -(lot?.onHand ?? 0);
    note = 'lot_below_zero';
  }
  if (tracking && delta > 0 && !lot && availability.lots.length >= maxActiveLots) return { skip: 'lot_limit' };
  // The ledger can release holds for a verified count, but not take untracked stock below 0 while any are held.
  if (!tracking && delta < 0 && availability.held > 0 && onHand + delta < 0) {
    delta = Math.min(0, -onHand);
    note = 'held_below_zero';
  }

  const mine = positions.filter(row => row.lotId === lotId);
  const assigned = mine.reduce((sum, row) => sum + row.quantity, 0);
  const unassigned = (tracking ? lot?.onHand ?? 0 : onHand) - assigned;
  const held = tracking ? lot?.reserved ?? 0 : availability.held;
  const binMoves: Plan['binMoves'] = [];
  let binIn: Plan['binIn'];
  if (delta < 0) {
    const need = -delta;
    const own = line.binId ? Math.min(need, mine.find(row => row.binId === line.binId)?.quantity ?? 0) : 0;
    // Enough comes out of bins that Unassigned covers the line and, where it can, the holds.
    let extra = Math.max(own, Math.min(assigned, need + held - unassigned));
    for (const row of [...mine].sort((a, b) => Number(b.binId === line.binId) - Number(a.binId === line.binId))) {
      if (extra <= 0) break;
      const quantity = Math.min(row.quantity, extra);
      binMoves.push({ from: row.binId, quantity });
      extra -= quantity;
    }
  } else if (delta > 0 && line.binId) {
    const bin = await stockRead(ctx, () => ctx.db.get(line.binId!));
    const room = positions.length < maxBinPositions || mine.some(row => row.binId === line.binId);
    if (bin?.branchId === line.branchId && unassigned >= held && room) binIn = line.binId;
    else note ??= 'bin_not_moved';
  }
  return { delta, note, tracking, lotId, lotReceipt, binMoves, binIn };
}

/**
 * Clears Needs recount on an item's last line, when the round counted every line of the item (not by bin), none was
 * skipped or clamped, every lot in stock had a line, and the item ends at 0 or more.
 */
async function clearsRecount(ctx: MutationCtx, line: Line, plan: Plan, level: Level) {
  if (!level?.needsRecount || plan.note || level.onHand + plan.delta < 0) return false;
  const lines = await countLinesForItem(ctx, line.sessionId, line.variantId);
  if (lines.length >= maxActiveLots + 50 || lines[lines.length - 1]?._id !== line._id) return false;
  if (lines.some(other => other.binId || other.status !== 'counted' || (other._id !== line._id && other.postSkip !== undefined))) return false;
  if (!plan.tracking) return true;
  const covered = new Set(lines.flatMap(other => other.lotId ? [other.lotId] : []));
  for (const other of lines) {
    if (other.lotId || !other.foundLot) continue;
    const lot = await lotByCode(ctx, line.variantId, other.foundLot.code);
    if (lot) covered.add(lot._id);
  }
  const lots = await physicalLots(ctx, { branchId: line.branchId, variantId: line.variantId });
  return lots.every(lot => covered.has(lot.lotId));
}

async function postLine(ctx: MutationCtx, session: Session, line: Line, lastOfItemHere: boolean): Promise<'posted' | 'skipped' | 'none'> {
  const diff = line.diff ?? 0;
  const level = await readStockLevel(ctx, line.branchId, line.variantId);
  const done = (patch: Partial<Line>) => ctx.db.patch(line._id, { frozenDelta: diff, ...patch });
  if (diff === 0 && !(level?.needsRecount && lastOfItemHere)) {
    await done({ postedDelta: 0 });
    return 'none';
  }
  let plan: Plan | { skip: string };
  try {
    plan = await planLine(ctx, line, level);
  } catch (error) {
    plan = { skip: skipCode(error) };
  }
  if ('skip' in plan) {
    await done({ postSkip: plan.skip });
    return 'skipped';
  }
  let clear = false;
  if (lastOfItemHere) {
    try {
      clear = await clearsRecount(ctx, line, plan, level);
      // The ledger checks the item's stock even for a zero movement.
      if (clear && plan.delta === 0) await stockAvailability(ctx, line, level?.onHand ?? 0, Date.now(), plan.tracking);
    } catch (error) {
      skipCode(error);
      clear = false;
    }
  }
  const markRecount = plan.note !== undefined && CLAMPS.has(plan.note);
  if (plan.delta === 0 && !clear && !markRecount) {
    await done({ postedDelta: 0, postSkip: plan.note });
    return 'none';
  }
  const actor = { email: session.approvedByLabel!, tokenIdentifier: session.approvedBy! };
  const key = `count:${session._id}:${line._id}`;
  const scope = { branchId: line.branchId, variantId: line.variantId };
  for (const [index, move] of plan.binMoves.entries()) {
    await moveBinStock(ctx, actor, { ...scope, from: move.from, to: null, lotId: plan.lotId, quantity: move.quantity, requestKey: `${key}:o${index}` });
  }
  const { movementId } = await writeStockMovement(ctx, {
    ...scope, delta: plan.delta, kind: 'count', sourceKey: key, sourceId: session._id,
    actor: actor.tokenIdentifier, actorLabel: actor.email, reasonCode: line.reasonCode, reason: line.note,
    verifiedCount: true, allowNegative: !plan.tracking || undefined,
    markRecount: markRecount || undefined, clearRecount: clear || undefined,
    lotAllocations: plan.delta !== 0 && plan.lotId ? [{ lotId: plan.lotId, quantity: Math.abs(plan.delta) }] : undefined,
    lotReceipt: plan.delta > 0 && !plan.lotId ? plan.lotReceipt : undefined,
  });
  if (plan.binIn) {
    const lotId = plan.lotId ?? (plan.lotReceipt ? (await lotByCode(ctx, line.variantId, plan.lotReceipt.code))?._id : undefined);
    await moveBinStock(ctx, actor, { ...scope, from: null, to: plan.binIn, lotId, quantity: plan.delta, requestKey: `${key}:in` });
  }
  await done({ movementId, postedDelta: plan.delta, postSkip: plan.note });
  return 'posted';
}

/** Sets the branch's last full count and, the first time, makes Block available. */
async function recordFullCount(ctx: MutationCtx, session: Session, now: number) {
  const policy = await readStockPolicy(ctx, session.branchId);
  const unlocks = policy?.blockUnlockedAt === undefined;
  const values = {
    lastFullCountAt: now, ...(unlocks ? { blockUnlockedAt: now } : {}),
    revision: (policy?.revision ?? 0) + 1, changedBy: session.approvedBy!, changedAt: now,
  };
  if (policy) await ctx.db.patch(policy._id, values);
  else await ctx.db.insert('stockBranchPolicies', { ...values, branchId: session.branchId, directOrder: false, directReceipt: false });
  if (unlocks) {
    await appendRecordHistory(ctx, {
      entityType: 'stockBranchPolicy', entityId: session.branchId, actor: session.approvedByLabel!, kind: 'block_unlocked',
      after: { sessionId: session._id },
    });
  }
}

/**
 * One scheduled posting run: handles the page at the round's cursor, then schedules the next page, or closes the
 * round. A whole-branch round that isn't partial sets the branch's last full count and unlocks Block.
 */
export async function postCountPage(ctx: MutationCtx, sessionId: Id<'stockCountSessions'>, cursor: string) {
  const session = await ctx.db.get(sessionId);
  if (!session || session.state !== 'posting' || (session.postCursor ?? '') !== cursor) return null;
  const result = await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q => q.eq('sessionId', sessionId))
    .paginate({ numItems: POST_PAGE, cursor: cursor || null });
  budgetPage(ctx, result.page);
  const budget = readBudget(ctx);
  let posted = 0;
  let skipped = 0;
  let stopped = false;
  let handled = 0;
  for (const [index, line] of result.page.entries()) {
    if (line.status !== 'counted' || line.frozenDelta !== undefined) continue;
    if (handled && (budget.documents > POST_READ_STOP.documents || budget.ranges > POST_READ_STOP.ranges || budget.bytes > POST_READ_STOP.bytes)) {
      stopped = true;
      break;
    }
    const next = result.page[index + 1];
    const outcome = await postLine(ctx, session, line, next?.variantId !== line.variantId);
    handled++;
    if (outcome === 'posted') posted++;
    if (outcome === 'skipped') skipped++;
  }
  const now = Date.now();
  const progress = { postedLines: session.postedLines + posted, skippedLines: session.skippedLines + skipped, lastActivityAt: now };
  if (stopped || !result.isDone) {
    const nextCursor = stopped ? cursor : result.continueCursor;
    await ctx.db.patch(session._id, { ...progress, postCursor: nextCursor });
    await ctx.scheduler.runAfter(0, internal.commerce.stockCount.postCountPage, { sessionId, cursor: nextCursor });
    return null;
  }
  await ctx.db.patch(session._id, { ...progress, state: 'posted', open: false, postCursor: undefined, postedAt: now, revision: session.revision + 1 });
  await removeOpenRoundMarker(ctx, sessionId);
  if (session.scope.kind === 'branch' && !roundIsPartial(session)) await recordFullCount(ctx, session, now);
  return null;
}
