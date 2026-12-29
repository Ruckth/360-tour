import { ConvexError } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readStockPolicy, type StaffActor } from '../../auth/model';
import { appendRecordHistory } from '../../audit/model';
import { budgetPage, readBudget, reserveWrites } from '../../lib/readBudget';
import { maxActiveLots, maxBinPositions, physicalLots, readBinPositions, readsTracking, stockAvailability } from './stockAvailability';
import { moveBinStock } from './stockBins';
import { countedDate, type MonthClosed } from './stockCountDating';
import { countLinesForItem, lotByCode, removeOpenRoundMarker, roundIsPartial } from './stockCountLines';
import { readStockLevel, stockError, stockRead, writeStockMovement } from './stockLedger';

/**
 * Posting an approved stocktake: scheduled pages of up to POST_PAGE lines, each line one `count` movement
 * (source key `count:<round>:<line>`) for the difference fixed at approval. Every line is checked with reads
 * before anything is written; a line the ledger would refuse is skipped with its reason and its item left for a
 * recount, and a lot that would go below 0 is clamped at 0 and marked for a recount. A line posts once:
 * `frozenDelta` marks it handled, and a page whose cursor is no longer the round's does nothing. A page that fails
 * anyway writes nothing; a lead's retry goes on line by line and then skips the line that fails (`restartPosting`).
 */

type Session = Doc<'stockCountSessions'>;
type Line = Doc<'stockCountLines'>;
type Level = Doc<'stockLevels'> | null;
type Scope = { branchId: Id<'branches'>; variantId: Id<'productVariants'> };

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

/** Reads only: whether the ledger takes a zero `count` movement for the item now. It checks the item's holds even then. */
async function zeroCountAllowed(ctx: MutationCtx, scope: Scope, onHand: number) {
  try {
    const availability = await stockAvailability(ctx, scope, onHand);
    return availability.held === 0 || (availability.unassigned ?? onHand) >= availability.held;
  } catch (error) {
    skipCode(error);
    return false;
  }
}

async function markLotCounted(ctx: MutationCtx, branchId: Id<'branches'>, lotId: Id<'stockLots'>, countedAt: number) {
  const position = await stockRead(ctx, () => ctx.db.query('stockLotBalances')
    .withIndex('by_branchId_and_lotId', q => q.eq('branchId', branchId).eq('lotId', lotId)).unique());
  if (!position || (position.countedAt ?? 0) >= countedAt) return;
  reserveWrites(ctx, 1);
  await ctx.db.patch(position._id, { countedAt });
}

/** A skipped line leaves its item for a recount, with a zero count movement, where the ledger takes one now. */
async function leaveForRecount(ctx: MutationCtx, session: Session, line: Line) {
  const scope = { branchId: line.branchId, variantId: line.variantId };
  const level = await readStockLevel(ctx, line.branchId, line.variantId);
  if (level?.needsRecount) {
    // Flagged already: this skipped line is a new reason, so lot counts from before it are too old.
    reserveWrites(ctx, 1);
    await ctx.db.patch(level._id, { recountSince: Date.now() });
    return;
  }
  if (!await stockRead(ctx, () => ctx.db.get(line.variantId))) return;
  if (!await zeroCountAllowed(ctx, scope, level?.onHand ?? 0)) return;
  await writeStockMovement(ctx, {
    ...scope, delta: 0, kind: 'count', sourceKey: `count:${session._id}:${line._id}:recount`, sourceId: session._id,
    actor: session.approvedBy!, actorLabel: session.approvedByLabel, markRecount: true,
  }, level);
}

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
    // The lot was created after the line was added, and the round lists it in a row of its own: that row has its count.
    if (existing && await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q =>
      q.eq('sessionId', line.sessionId).eq('variantId', line.variantId).eq('lotId', existing._id)).first())) return { skip: 'lot_already_listed' };
    lotId = existing?._id;
    if (!lotId) lotReceipt = found;
  }
  const lot = lotId ? availability.lots.find(row => row.lotId === lotId) : undefined;
  const lotOnHand = lot?.onHand ?? 0;
  // A clamp at a lot or item already at 0 moves nothing (never −0).
  if (tracking && delta < 0 && lotOnHand + delta < 0) {
    delta = lotOnHand > 0 ? -lotOnHand : 0;
    note = 'lot_below_zero';
  }
  if (tracking && delta > 0 && !lot && availability.lots.length >= maxActiveLots) return { skip: 'lot_limit' };
  // The ledger can release holds for a verified count, but not take untracked stock below 0 while any are held.
  if (!tracking && delta < 0 && availability.held > 0 && onHand + delta < 0) {
    delta = onHand > 0 ? -onHand : 0;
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

/**
 * Records that a posted line's whole lot was counted, matching or not, while the item needs a recount (a flag raised
 * later is newer than any count so far). A bin's line counts only part of a lot. The time is that of the earliest
 * count in the line's total, so units counted before the flag was raised never clear it. A flag without a time can't
 * be compared, so a round leaves no count time for it.
 */
async function recordLotCount(ctx: MutationCtx, line: Line, lotId: Id<'stockLots'> | undefined, level: Level) {
  if (!lotId || line.binId || line.countedFrom === undefined || !level?.needsRecount || level.recountSince === undefined) return;
  await markLotCounted(ctx, line.branchId, lotId, line.countedFrom);
}

async function postLine(
  ctx: MutationCtx, session: Session, line: Line, lastOfItemHere: boolean, monthClosed: MonthClosed,
): Promise<'posted' | 'skipped' | 'none'> {
  const diff = line.diff ?? 0;
  const level = await readStockLevel(ctx, line.branchId, line.variantId);
  const done = (patch: Partial<Line>) => ctx.db.patch(line._id, { frozenDelta: diff, ...patch });
  if (diff === 0 && !(level?.needsRecount && lastOfItemHere)) {
    await recordLotCount(ctx, line, line.lotId, level);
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
    await leaveForRecount(ctx, session, line);
    return 'skipped';
  }
  let clear = false;
  if (lastOfItemHere) {
    try {
      clear = await clearsRecount(ctx, line, plan, level);
    } catch (error) {
      skipCode(error);
      clear = false;
    }
    // The ledger checks the item's stock and holds even for a zero movement.
    if (clear && plan.delta === 0) clear = await zeroCountAllowed(ctx, line, level?.onHand ?? 0);
  }
  const markRecount = plan.delta !== 0 && plan.note !== undefined && CLAMPS.has(plan.note);
  if (plan.delta === 0 && !clear && !markRecount) {
    if (!plan.note) await recordLotCount(ctx, line, plan.lotId ?? line.lotId, level);
    await done({ postedDelta: 0, postSkip: plan.note });
    return 'none';
  }
  const actor = { email: session.approvedByLabel!, tokenIdentifier: session.approvedBy! };
  const key = `count:${session._id}:${line._id}`;
  const scope = { branchId: line.branchId, variantId: line.variantId };
  for (const [index, move] of plan.binMoves.entries()) {
    await moveBinStock(ctx, actor, { ...scope, from: move.from, to: null, lotId: plan.lotId, quantity: move.quantity, requestKey: `${key}:o${index}` });
  }
  // A clamped difference no longer is what was counted, so it keeps today's date.
  const dated = plan.note && CLAMPS.has(plan.note) ? undefined
    : await countedDate(ctx, session, line, plan.delta, level?.onHand ?? 0, monthClosed);
  const { movementId } = await writeStockMovement(ctx, {
    ...(dated === undefined ? {} : { createdAt: dated, postedAt: Date.now() }),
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
  if (!plan.note) {
    // A found lot exists only now that its movement is posted.
    const lotId = plan.lotId ?? line.lotId ??
      (plan.lotReceipt && level?.needsRecount ? (await lotByCode(ctx, line.variantId, plan.lotReceipt.code))?._id : undefined);
    await recordLotCount(ctx, line, lotId, level);
  }
  await done({ movementId, postedDelta: plan.delta, postSkip: plan.note });
  return 'posted';
}

/** A whole-branch round counted in full and posted without a skipped line: it sets the last full count and unlocks Block. */
export function postedAsFullCount(session: Pick<Session, 'scope' | 'partial' | 'totals' | 'skippedLines'>) {
  return session.scope.kind === 'branch' && !roundIsPartial(session) && session.skippedLines === 0;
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
 * One scheduled posting run: handles the page at the round's cursor (one line after a failed run), then schedules
 * the next page, or closes the round. A full count (`postedAsFullCount`) sets the branch's last full count and unlocks Block.
 */
export async function postCountPage(ctx: MutationCtx, sessionId: Id<'stockCountSessions'>, cursor: string, monthClosed: MonthClosed) {
  const session = await ctx.db.get(sessionId);
  if (!session || session.state !== 'posting' || (session.postCursor ?? '') !== cursor) return null;
  const result = await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q => q.eq('sessionId', sessionId))
    .paginate({ numItems: session.postSingle ? 1 : POST_PAGE, cursor: cursor || null });
  budgetPage(ctx, result);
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
    const outcome = await postLine(ctx, session, line, next?.variantId !== line.variantId, monthClosed);
    handled++;
    if (outcome === 'posted') posted++;
    if (outcome === 'skipped') skipped++;
  }
  const now = Date.now();
  const progress = { postedLines: session.postedLines + posted, skippedLines: session.skippedLines + skipped, lastActivityAt: now };
  if (stopped || !result.isDone) {
    const nextCursor = stopped ? cursor : result.continueCursor;
    const postJobId = await ctx.scheduler.runAfter(0, internal.commerce.stockCount.postCountPage, { sessionId, cursor: nextCursor });
    // One-line runs count down over the page that failed, then posting goes back to full pages.
    const postSingle = session.postSingle ? session.postSingle - 1 || undefined : undefined;
    await ctx.db.patch(session._id, { ...progress, postCursor: nextCursor, postJobId, postSingle });
    return null;
  }
  await ctx.db.patch(session._id, {
    ...progress, state: 'posted', open: false, postCursor: undefined, postJobId: undefined, postSingle: undefined, postedAt: now,
    revision: session.revision + 1,
  });
  await removeOpenRoundMarker(ctx, sessionId);
  if (postedAsFullCount({ ...session, skippedLines: progress.skippedLines })) await recordFullCount(ctx, session, now);
  return null;
}

/** A posting round whose scheduled run is no longer waiting or running: it failed (or is gone), and a lead can retry. */
export async function postingStopped(ctx: QueryCtx, session: Session) {
  if (session.state !== 'posting') return false;
  const job = session.postJobId ? await ctx.db.system.get(session.postJobId) : null;
  return job?.state.kind !== 'pending' && job?.state.kind !== 'inProgress';
}

/**
 * A lead restarts a stopped posting. After a failed run posting goes on one line per run for a page's worth of lines;
 * when a one-line run fails too, the next retry skips that line (`post_failed`, its item left for a recount) and goes
 * back to full pages. A failed run writes nothing, so each line still posts at most once.
 */
export async function restartPosting(ctx: MutationCtx, actor: StaffActor, session: Session) {
  if (!await postingStopped(ctx, session)) stockError('COUNT_STILL_POSTING', 'This count is still posting. Reload in a moment to see it.');
  let cursor = session.postCursor ?? '';
  let skipped = 0;
  if (session.postSingle) {
    const { page: [line], continueCursor } = await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q =>
      q.eq('sessionId', session._id)).paginate({ numItems: 1, cursor: cursor || null });
    if (line) {
      if (line.status === 'counted' && line.frozenDelta === undefined) {
        await ctx.db.patch(line._id, { frozenDelta: line.diff ?? 0, postSkip: 'post_failed' });
        await leaveForRecount(ctx, session, line);
        await appendRecordHistory(ctx, {
          entityType: 'stockCount', entityId: session._id, actor: actor.email, kind: 'count_line_skipped', after: { lineId: line._id, label: line.label },
        });
        skipped = 1;
      }
      cursor = continueCursor;
    }
  }
  const postJobId = await ctx.scheduler.runAfter(0, internal.commerce.stockCount.postCountPage, { sessionId: session._id, cursor });
  await ctx.db.patch(session._id, {
    postCursor: cursor, postJobId, postSingle: session.postSingle ? undefined : POST_PAGE, skippedLines: session.skippedLines + skipped,
    lastActivityAt: Date.now(),
  });
}
