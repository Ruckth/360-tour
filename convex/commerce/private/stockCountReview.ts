import type { PaginationOptions } from 'convex/server';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readStockPolicy, type StaffActor } from '../../auth/model';
import { appendRecordHistory } from '../../audit/model';
import { activeLeads } from './stockAccess';
import { readLotMovement } from './stockExpansionLedger';
import { budgetPage, countScopeLabel, readCountSession, requireCountAccess, validCounters, type readCountAccess } from './stockCount';
import { changeTotals, countLinesForItem, countPendingNewStock, firstCountLineForItem, lineTotals, roundIsPartial } from './stockCountLines';
import { postedAsFullCount, postingStopped, restartPosting } from './stockCountPosting';
import { readStockLevel, stockError, stockRead } from './stockLedger';
import { STOCK_LINE_LIMIT, stockOperationKey, stockPage } from './stockOperations';

/**
 * Stocktake review: system numbers for leads (never on the count sheet), recounts, reasons and the approver rule.
 * Approval hands the round to posting (stockCountPosting.ts).
 */

type Session = Doc<'stockCountSessions'>;
type Line = Doc<'stockCountLines'>;
type Round = { branchId: Id<'branches'>; sessionId: Id<'stockCountSessions'> };

const SHORT_REASONS = ['damaged', 'unrecorded_use', 'expired', 'entry_error', 'other'];
const OVER_REASONS = ['found', 'entry_error', 'other'];
const NOTE_MAX = 500;
/** Entries read to say how many items the approver counted ("You counted 81 items"). */
const COUNTED_SHOWN = 100;
/** Found lots not tied to a real lot that approval checks for a taken code; a round with more can't be approved. */
const FOUND_CHECKED = 50;
/**
 * Lines without a reason read to find the lot lines that need none, and lot items read for their net. With more lines
 * left the plain count stands (netting lots are few); lines of items past the read are taken to need a reason.
 */
const REASONS_CHECKED = 50;
const ITEMS_CHECKED = 10;
/**
 * Changed lines read, each with its live stock, to warn how many would end below 0 at posting ("N or more" past it).
 * Two reads a line: kept small so the review header stays inside the read budget beside the approver check.
 */
const BELOW_ZERO_CHECKED = 15;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** System numbers appear once a round has been sent: under review, in a recount, posting or posted (or cancelled after sending). */
function requireReviewable(session: Session) {
  const sent = session.state === 'review' || session.state === 'recount' || session.state === 'posting' || session.state === 'posted' ||
    (session.state === 'cancelled' && session.submittedAt !== undefined);
  if (!sent) stockError('COUNT_REVIEW_NOT_READY', 'This count hasn’t been sent for review yet.');
}

function requireInReview(session: Session) {
  if (session.state !== 'review') stockError('COUNT_NOT_IN_REVIEW', 'This count isn’t waiting for approval.');
}

function requireRevision(actual: number, expected: number) {
  if (actual !== expected) stockError('STALE_COUNT', 'This count changed since you opened it. Reload to see the latest.');
}

/** How many lines the actor saved in this round (bounded). Any save at all makes them a counter of the round. */
async function linesCountedBy(ctx: QueryCtx, sessionId: Id<'stockCountSessions'>, actor: StaffActor) {
  const entries = await stockRead(ctx, () => ctx.db.query('stockCountEntries').withIndex('by_sessionId_and_actor_and_clientKey', q =>
    q.eq('sessionId', sessionId).eq('actor', actor.tokenIdentifier)).take(COUNTED_SHOWN + 1));
  return { lines: Math.min(new Set(entries.map(entry => entry.lineId)).size, COUNTED_SHOWN), atLeast: entries.length > COUNTED_SHOWN };
}

type Leads = Awaited<ReturnType<typeof activeLeads>>;

/** Whether a lead other than the actor didn't count in the round, and so may approve it. With more leads than read, one may. */
async function otherLeadMayApprove(ctx: QueryCtx, sessionId: Id<'stockCountSessions'>, actor: StaffActor, leads: Leads) {
  if (leads.more) return true;
  for (const lead of leads.staff) {
    if (lead.tokenIdentifier === actor.tokenIdentifier) continue;
    const entry = await stockRead(ctx, () => ctx.db.query('stockCountEntries').withIndex('by_sessionId_and_actor_and_clientKey', q =>
      q.eq('sessionId', sessionId).eq('actor', lead.tokenIdentifier!)).first());
    if (!entry) return true;
  }
  return false;
}

/**
 * The approver rule. The owner may always approve. A lead who counted in the round may not when the branch has
 * two or more active leads (`ownerOnly` when every other lead counted too); with one, they may after confirming,
 * and the round is marked self-approved.
 */
async function approvalFor(ctx: QueryCtx, session: Session, actor: StaffActor, access: Awaited<ReturnType<typeof readCountAccess>>) {
  const [counted, leads] = await Promise.all([linesCountedBy(ctx, session._id, actor), activeLeads(ctx, session.branchId)]);
  const selfApproval = counted.lines > 0;
  const status = session.state !== 'review' ? 'closed' as const
    : access.owner || !selfApproval ? 'ready' as const
    : !leads.more && leads.staff.length < 2 ? 'confirmSelfApproval' as const
    : await otherLeadMayApprove(ctx, session._id, actor, leads) ? 'anotherLead' as const : 'ownerOnly' as const;
  return { status, selfApproval, counted, activeLeads: leads.staff.length };
}

/**
 * Changed lines still without a reason. A reason is needed only where the item's total changed: lot lines that net
 * to zero within their item need none.
 */
async function missingReasons(ctx: QueryCtx, session: Session) {
  const unreasoned = Math.max(0, session.totals.changed - (session.totals.reasoned ?? 0));
  if (unreasoned === 0 || unreasoned > REASONS_CHECKED) return unreasoned;
  const lines = await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_changed_and_reasonCode', q =>
    q.eq('sessionId', session._id).eq('changed', true).eq('reasonCode', undefined)).take(REASONS_CHECKED));
  const netsToZero = new Map<Id<'productVariants'>, boolean>();
  let exempt = 0;
  for (const line of lines) {
    if (line.status !== 'counted' || (!line.lotId && !line.foundLot)) continue;
    if (!netsToZero.has(line.variantId)) {
      if (netsToZero.size >= ITEMS_CHECKED) continue;
      const item = await countLinesForItem(ctx, session._id, line.variantId);
      netsToZero.set(line.variantId, item.reduce((sum, other) => sum + (other.status === 'counted' ? other.diff ?? 0 : 0), 0) === 0);
    }
    if (netsToZero.get(line.variantId)) exempt++;
  }
  return unreasoned - exempt;
}

/**
 * A found lot nobody received is created when the round posts. Once a real lot of the item has taken its code with
 * another expiry it can't be: the lead sends the line back to be counted as 0, and its units are counted in a new round.
 */
async function lotCodeTaken(ctx: QueryCtx, line: Line) {
  if (line.lotId || !line.foundLot || line.status !== 'counted' || !line.countedQty) return false;
  const lot = await stockRead(ctx, () => ctx.db.query('stockLots').withIndex('by_variantId_and_code', q =>
    q.eq('variantId', line.variantId).eq('code', line.foundLot!.code)).unique());
  return lot !== null && lot.expiresAt !== line.foundLot.expiresAt;
}

/** Found lots not tied to a real lot whose code was taken; `tooMany`: more than approval checks. */
async function takenFoundLots(ctx: QueryCtx, sessionId: Id<'stockCountSessions'>) {
  const found = await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_lotId_and_foundLotCode', q =>
    q.eq('sessionId', sessionId).eq('lotId', undefined).gte('foundLot.code', '')).take(FOUND_CHECKED + 1));
  const taken: Line[] = [];
  for (const line of found.slice(0, FOUND_CHECKED)) if (await lotCodeTaken(ctx, line)) taken.push(line);
  return { taken, tooMany: found.length > FOUND_CHECKED };
}

/** Live stock for a line: its lot's balance for a lot line, 0 for a found lot not yet real, else the item's. */
async function liveOnHand(ctx: QueryCtx, line: Line) {
  if (line.lotId) {
    return (await stockRead(ctx, () => ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q =>
      q.eq('branchId', line.branchId).eq('lotId', line.lotId!)).unique()))?.onHand ?? 0;
  }
  return line.foundLot ? 0 : (await readStockLevel(ctx, line.branchId, line.variantId))?.onHand ?? 0;
}

/**
 * Changed lines that would end below 0 at posting: live stock plus the counted difference (a sale since the count
 * can take an item below what was counted). Reads at most BELOW_ZERO_CHECKED; `atLeast` when more changed lines wait.
 */
async function linesBelowZero(ctx: QueryCtx, session: Session) {
  const lines = await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_changed_and_reasonCode', q =>
    q.eq('sessionId', session._id).eq('changed', true)).take(BELOW_ZERO_CHECKED + 1));
  let below = 0;
  for (const line of lines.slice(0, BELOW_ZERO_CHECKED)) {
    if (line.status === 'counted' && await liveOnHand(ctx, line) + (line.diff ?? 0) < 0) below++;
  }
  return { lines: below, atLeast: lines.length > BELOW_ZERO_CHECKED };
}

/** Lines still waiting in a recount. A recount holds at most one send-back (≤ STOCK_LINE_LIMIT lines). */
async function recountWaiting(ctx: QueryCtx, session: Session) {
  if (session.state !== 'recount') return { lines: 0, atLeast: false };
  const waiting = await stockRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_status', q =>
    q.eq('sessionId', session._id).eq('status', 'recount')).take(STOCK_LINE_LIMIT + 1));
  return { lines: Math.min(waiting.length, STOCK_LINE_LIMIT), atLeast: waiting.length > STOCK_LINE_LIMIT };
}

/** Whether this round's own posting set the branch's Block unlock (the same mutation writes both, at one time). */
async function unlockedBlockHere(ctx: QueryCtx, session: Session) {
  if (session.state !== 'posted' || !postedAsFullCount(session) || session.postedAt === undefined) return false;
  return (await readStockPolicy(ctx, session.branchId))?.blockUnlockedAt === session.postedAt;
}

// ── Reads (leads and the owner) ───────────────────────────────────────────

/** The review header: units summary, what blocks approval, the approver's state and posting progress. */
export async function readCountReview(ctx: QueryCtx, actor: StaffActor, { branchId, sessionId }: Round) {
  const access = await requireCountAccess(ctx, actor, branchId, 'canLead');
  const session = await readCountSession(ctx, branchId, sessionId);
  requireReviewable(session);
  const { totals } = session;
  const overLines = totals.overLines ?? 0;
  const open = session.state === 'review' || session.state === 'recount';
  const approval = await approvalFor(ctx, session, actor, access);
  const stopped = await postingStopped(ctx, session);
  const found = open ? await takenFoundLots(ctx, session._id) : { taken: [], tooMany: false };
  return {
    _id: session._id, state: session.state, revision: session.revision, scope: session.scope, scopeLabel: await countScopeLabel(ctx, session),
    blind: session.blind, partial: roundIsPartial(session), recountUnits: session.recountUnits, createdByLabel: session.createdByLabel,
    startedAt: session.startedAt, submittedAt: session.submittedAt,
    totals: {
      lines: totals.lines, counted: totals.counted, changed: totals.changed, overRule: totals.overRule,
      match: totals.counted - totals.changed,
      short: { lines: totals.changed - overLines, units: totals.shortUnits ?? 0 },
      over: { lines: overLines, units: totals.overUnits ?? 0 },
      /** Changed lines needing a reason: lot lines netting to zero within their item need none. */
      missingReasons: open ? await missingReasons(ctx, session) : 0,
      newStock: open && session.scope.kind === 'branch' ? await countPendingNewStock(ctx, session._id) : 0,
      /** Found lots whose code another lot took with a different expiry: approval waits until they count 0. */
      lotCodeTaken: found.taken.length,
      /** More found lots than approval checks: the round can't be approved. */
      tooManyFoundLots: found.tooMany,
      /** Changed lines that would end below 0 at posting (bounded; `atLeast` past the read). Under review only. */
      belowZero: session.state === 'review' ? await linesBelowZero(ctx, session) : { lines: 0, atLeast: false },
      /** Lines still waiting in a recount. */
      recountLines: await recountWaiting(ctx, session),
    },
    approval,
    posting: {
      posted: session.postedLines, skipped: session.skippedLines, selfApproved: session.selfApproved ?? false,
      approvedByLabel: session.approvedByLabel, approvedAt: session.approvedAt, postedAt: session.postedAt,
      /** The last posting run failed: a lead can retry. After a one-line run failed, the retry skips that line. */
      stopped, skipsLineOnRetry: session.postSingle !== undefined,
      /** Posted as a full count: it set the branch's last full count. Not with a skipped line. */
      fullCount: session.state === 'posted' && postedAsFullCount(session),
      /** This round's posting is what made Block available (a later full count doesn't). */
      unlockedBlock: await unlockedBlockHere(ctx, session),
    },
    permissions: {
      canSendBack: session.state === 'review', canSetReasons: session.state === 'review',
      canApprove: approval.status === 'ready' || approval.status === 'confirmSelfApproval',
      canRetryPosting: stopped,
    },
  };
}

/** A changed line with its system numbers, the first count of a recount, and what posting would leave (live). */
async function reviewLine(ctx: QueryCtx, line: Line, live: boolean) {
  const lot = line.lotId ? await stockRead(ctx, () => ctx.db.get(line.lotId!)) : null;
  const onHandNow = live ? await liveOnHand(ctx, line) : null;
  const afterPosting = onHandNow === null ? null : onHandNow + (line.diff ?? 0);
  return {
    _id: line._id, variantId: line.variantId, lotId: line.lotId, binId: line.binId, foundLot: line.foundLot,
    lotCode: lot?.code ?? line.foundLot?.code, lotExpiresAt: lot?.expiresAt ?? line.foundLot?.expiresAt,
    label: line.label, sku: line.sku, status: line.status, addedAfterStart: line.addedAfterStart,
    countedQty: line.countedQty, countedAt: line.countedAt, countedByLabel: line.countedByLabel,
    snapshotOnHand: line.snapshotOnHand, systemAtCount: line.systemAtCount, diff: line.diff, overRule: line.overRule,
    reasonCode: line.reasonCode, note: line.note, firstCount: line.firstCount, recountRound: line.recountRound,
    recountAssignee: line.recountAssignee, revision: line.revision,
    /** Live stock (the lot for a lot line) and what it would be after posting; below 0 posts and marks Needs recount (a lot stops at 0). */
    onHandNow, afterPosting, negativeAfterPosting: afterPosting !== null && afterPosting < 0,
    /** Blocks approval until resolved: `lot_code_taken` (see `lotCodeTaken`). */
    blocking: live && await lotCodeTaken(ctx, line) ? 'lot_code_taken' as const : undefined,
    posted: line.movementId !== undefined, postSkip: line.postSkip, frozenDelta: line.frozenDelta, postedDelta: line.postedDelta,
  };
}

/** Changed lines, paged. */
export async function readCountReviewLines(ctx: QueryCtx, actor: StaffActor, args: Round & { paginationOpts: PaginationOptions }) {
  await requireCountAccess(ctx, actor, args.branchId, 'canLead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  requireReviewable(session);
  const result = await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_changed_and_reasonCode', q =>
    q.eq('sessionId', session._id).eq('changed', true)).paginate(stockPage(args.paginationOpts));
  budgetPage(ctx, result.page);
  const live = session.state === 'review' || session.state === 'recount';
  return { ...result, page: await Promise.all(result.page.map(line => reviewLine(ctx, line, live))) };
}

/**
 * Lines posting skipped (no movement, item left for a recount) or posted differently (a clamp, a bin note), changed
 * or not: an unchanged line skipped while clearing Needs recount is listed too. Paged; leads and the owner.
 */
export async function readCountPostingNotes(ctx: QueryCtx, actor: StaffActor, args: Round & { paginationOpts: PaginationOptions }) {
  await requireCountAccess(ctx, actor, args.branchId, 'canLead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  requireReviewable(session);
  const result = await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_postSkip', q =>
    q.eq('sessionId', session._id).gte('postSkip', '')).paginate(stockPage(args.paginationOpts));
  budgetPage(ctx, result.page);
  return { ...result, page: await Promise.all(result.page.map(line => reviewLine(ctx, line, false))) };
}

/**
 * The movements a round posted (`sourceId` = the round), newest first, for anyone who may read the round: the owner
 * needs no stock grant. A blind round's numbers stay with leads and the owner. A zero move is labelled by what it did
 * to Needs recount: `cleared` (the item was fully counted) or `marked` (a skipped line left it for a recount).
 */
export async function readCountPostedChanges(ctx: QueryCtx, actor: StaffActor, args: Round & { paginationOpts: PaginationOptions }) {
  const access = await requireCountAccess(ctx, actor, args.branchId, 'canRead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  if (session.blind && !access.canLead) stockError('STOCK_FORBIDDEN', 'You do not have the required stock permission for this branch.');
  const result = await ctx.db.query('stockMovements').withIndex('by_branch_and_source', q =>
    q.eq('branchId', session.branchId).eq('sourceId', session._id)).order('desc').paginate(stockPage(args.paginationOpts));
  budgetPage(ctx, result.page);
  const page = await Promise.all(result.page.map(async movement => {
    const variant = movement.itemLabel ? null : await stockRead(ctx, () => ctx.db.get(movement.variantId));
    return {
      _id: movement._id, variantId: movement.variantId, delta: movement.delta, createdAt: movement.createdAt,
      itemLabel: movement.itemLabel ?? (variant?.productName ? `${variant.productName} · ${variant.label}` : variant?.label) ?? 'Stock item',
      sku: movement.sku ?? variant?.sku, reasonCode: movement.reasonCode, reason: movement.reason,
      recount: movement.delta !== 0 ? undefined : movement.sourceKey.endsWith(':recount') ? 'marked' as const : 'cleared' as const,
    };
  }));
  return { ...result, page };
}

type SalesCursor = { kind: 0 | 1; cursor: string | null };
const SALE_KINDS = ['sale', 'room_bill'] as const;

function salesCursor(cursor: string | null): SalesCursor {
  if (cursor === null) return { kind: 0, cursor: null };
  try {
    const parsed = JSON.parse(cursor) as SalesCursor;
    if ((parsed.kind === 0 || parsed.kind === 1) && (parsed.cursor === null || typeof parsed.cursor === 'string')) return parsed;
  } catch { /* refused below */ }
  return stockError('INVALID_STOCK_CURSOR', 'This list changed. Reload it.');
}

/** Whether the item was counted before or after the sale; for a lot sale, by the lots it took. Null when the item isn't in the round. */
async function saleTiming(ctx: QueryCtx, session: Session, movement: Doc<'stockMovements'>) {
  const first = await firstCountLineForItem(ctx, session._id, movement.variantId);
  if (!first) return null;
  let lines: (Line | null)[] = [first];
  if (first.lotId || first.foundLot) {
    const evidence = await readLotMovement(ctx, movement._id);
    lines = evidence ? await Promise.all(evidence.allocations.map(({ lotId }) => stockRead(ctx, () => ctx.db.query('stockCountLines')
      .withIndex('by_sessionId_and_variantId_and_lotId', q => q.eq('sessionId', session._id).eq('variantId', movement.variantId).eq('lotId', lotId)).first()))) : [];
  }
  const times = lines.map(line => line?.status === 'counted' ? line.countedAt ?? null : null);
  if (!times.length || times.every(time => time === null)) return 'notCounted' as const;
  if (times.every(time => time !== null && time > movement.createdAt)) return 'afterSale' as const;
  if (times.every(time => time !== null && time <= movement.createdAt)) return 'beforeSale' as const;
  return 'mixed' as const;
}

/**
 * Sales and room bills since the round started, newest first, for the round's items: sales and then room bills,
 * each paged by date. A sale the item was counted after is inside the count; one after the count is kept.
 */
export async function readCountSalesWindow(ctx: QueryCtx, actor: StaffActor, args: Round & { paginationOpts: PaginationOptions }) {
  await requireCountAccess(ctx, actor, args.branchId, 'canLead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  requireReviewable(session);
  const at = salesCursor(args.paginationOpts.cursor);
  const end = session.postedAt ?? session.cancelledAt;
  const result = await ctx.db.query('stockMovements').withIndex('by_branch_and_kind_and_date', q => {
    const range = q.eq('branchId', session.branchId).eq('kind', SALE_KINDS[at.kind]).gte('createdAt', session.startedAt);
    return end === undefined ? range : range.lte('createdAt', end);
  }).order('desc').paginate(stockPage({ numItems: args.paginationOpts.numItems, cursor: at.cursor }));
  budgetPage(ctx, result.page);
  const page = [];
  for (const movement of result.page) {
    const counted = await saleTiming(ctx, session, movement);
    if (counted === null) continue;
    page.push({
      _id: movement._id, variantId: movement.variantId, itemLabel: movement.itemLabel, sku: movement.sku, kind: movement.kind,
      delta: movement.delta, createdAt: movement.createdAt, sourceId: movement.sourceId, counted,
    });
  }
  const lastKind = at.kind === SALE_KINDS.length - 1;
  const next: SalesCursor | null = !result.isDone ? { kind: at.kind, cursor: result.continueCursor } : lastKind ? null : { kind: 1, cursor: null };
  return { page, isDone: next === null, continueCursor: next === null ? '' : JSON.stringify(next) };
}

// ── Review actions (leads and the owner) ─────────────────────────────────

/**
 * Sends counted lines back to be counted again, in a new recount of the round: the first count is kept (once), the
 * count and its reason are cleared, and the round waits for the recount. Only these lines take counts in it. The
 * counter stays blind. Without an assignee, any counter may recount; leads and the owner always may.
 */
export async function sendLinesBack(ctx: MutationCtx, actor: StaffActor, args: Round & {
  lineIds: Id<'stockCountLines'>[]; assignee?: Id<'staffGrants'>; expectedRevision: number;
}) {
  await requireCountAccess(ctx, actor, args.branchId, 'canLead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  requireInReview(session);
  requireRevision(session.revision, args.expectedRevision);
  const lineIds = [...new Set(args.lineIds)];
  if (lineIds.length < 1 || lineIds.length > STOCK_LINE_LIMIT) stockError('INVALID_COUNT_LINES', 'Send back 1–50 lines at a time.');
  if (args.assignee) {
    await validCounters(ctx, session.branchId, [args.assignee]);
    if (session.counters?.length && !session.counters.includes(args.assignee)) stockError('COUNT_COUNTER_INVALID', 'Choose one of this count’s counters.');
  }
  let totals = session.totals;
  const recountRound = (session.recountRound ?? 0) + 1;
  for (const lineId of lineIds) {
    const line = await stockRead(ctx, () => ctx.db.get(lineId));
    if (!line || line.sessionId !== session._id) stockError('COUNT_LINE_NOT_FOUND', 'This line is not in the count.');
    if (line.status !== 'counted') stockError('COUNT_LINE_NOT_COUNTED', 'Send back only lines that were counted.');
    const by = line.countedByLabel ?? (await stockRead(ctx, () => ctx.db.query('stockCountEntries').withIndex('by_lineId', q =>
      q.eq('lineId', line._id)).order('desc').first()))?.actorLabel ?? '';
    const firstCount = line.firstCount ?? { qty: line.countedQty!, systemAtCount: line.systemAtCount!, by, at: line.countedAt! };
    totals = changeTotals(totals, lineTotals(line), lineTotals({ status: 'recount', changed: false, overRule: false, diff: undefined, reasonCode: undefined }));
    await ctx.db.patch(line._id, {
      status: 'recount', countedQty: undefined, countedAt: undefined, countedByLabel: undefined, systemAtCount: undefined, diff: undefined,
      changed: false, overRule: false, reasonCode: undefined, note: undefined, firstCount,
      recountRound, recountAssignee: args.assignee, revision: line.revision + 1,
    });
  }
  const revision = session.revision + 1;
  await ctx.db.patch(session._id, { state: 'recount', recountRound, totals, lastActivityAt: Date.now(), revision });
  await appendRecordHistory(ctx, {
    entityType: 'stockCount', entityId: session._id, actor: actor.email, kind: 'count_sent_back',
    after: { lines: lineIds.length, assigned: args.assignee !== undefined },
  });
  return { revision };
}

/** Reasons for changed lines (≤50): short and over lines have their own reasons, and Other needs a note. */
export async function setLineReasons(ctx: MutationCtx, actor: StaffActor, args: Round & {
  entries: { lineId: Id<'stockCountLines'>; reasonCode: string; note?: string; expectedRevision: number }[];
}) {
  await requireCountAccess(ctx, actor, args.branchId, 'canLead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  requireInReview(session);
  if (args.entries.length < 1 || args.entries.length > STOCK_LINE_LIMIT) stockError('INVALID_COUNT_ENTRIES', 'Set 1–50 reasons at a time.');
  let totals = session.totals;
  let changed = 0;
  for (const entry of args.entries) {
    const line = await stockRead(ctx, () => ctx.db.get(entry.lineId));
    if (!line || line.sessionId !== session._id) stockError('COUNT_LINE_NOT_FOUND', 'This line is not in the count.');
    if (line.status !== 'counted' || !line.changed) stockError('COUNT_LINE_UNCHANGED', 'Only a line that changed needs a reason.');
    requireRevision(line.revision, entry.expectedRevision);
    const short = (line.diff ?? 0) < 0;
    if (!(short ? SHORT_REASONS : OVER_REASONS).includes(entry.reasonCode)) {
      stockError('COUNT_REASON_INVALID', short
        ? 'Choose Damaged, Used and not recorded, Expired, Entry error or Other for a line counted short.'
        : 'Choose Found, Entry error or Other for a line counted over.');
    }
    const note = entry.note?.trim() || undefined;
    if (note && note.length > NOTE_MAX) stockError('COUNT_NOTE_TOO_LONG', `Keep the note within ${NOTE_MAX} characters.`);
    if (entry.reasonCode === 'other' && !note) stockError('COUNT_NOTE_REQUIRED', 'Add a note when you choose Other.');
    if (line.reasonCode === entry.reasonCode && line.note === note) continue;
    totals = changeTotals(totals, lineTotals(line), lineTotals({ ...line, reasonCode: entry.reasonCode }));
    await ctx.db.patch(line._id, { reasonCode: entry.reasonCode, note, revision: line.revision + 1 });
    changed++;
  }
  if (!changed) return { revision: session.revision };
  const revision = session.revision + 1;
  await ctx.db.patch(session._id, { totals, lastActivityAt: Date.now(), revision });
  return { revision };
}

type ApproveArgs = Round & { operationKey: string; expectedRevision: number; confirmSelfApproval?: boolean; asPartial?: boolean };

/**
 * Approves a round under review and starts posting it. Every changed line needs a reason where its item's total
 * changed. A whole-branch round approved in full waits until stock that arrived after the start is counted.
 * Idempotent by operation key.
 */
export async function approveCountRound(ctx: MutationCtx, actor: StaffActor, args: ApproveArgs) {
  const { branchId, sessionId, operationKey, ...payload } = args;
  const access = await requireCountAccess(ctx, actor, branchId, 'canLead');
  const key = await stockOperationKey(ctx, actor, branchId, 'count_approve', operationKey, { sessionId, ...payload });
  const session = await readCountSession(ctx, branchId, sessionId);
  if (key.previous) return { sessionId, selfApproved: session.selfApproved ?? false, partial: session.partial ?? false };
  requireInReview(session);
  requireRevision(session.revision, args.expectedRevision);
  const missing = await missingReasons(ctx, session);
  if (missing > 0) {
    stockError('COUNT_REASONS_REQUIRED', `Choose a reason for ${plural(missing, 'line', 'lines')} before approving.`, { lines: missing });
  }
  const { taken, tooMany } = await takenFoundLots(ctx, session._id);
  if (tooMany) {
    stockError('COUNT_FOUND_LOTS_LIMIT', `This count has more than ${FOUND_CHECKED} found lots, more than one approval can check. Cancel it, and count found lots in smaller rounds.`,
      { limit: FOUND_CHECKED });
  }
  if (taken.length) {
    const code = taken[0].foundLot!.code;
    stockError('COUNT_LOT_CODE_TAKEN', taken.length === 1
      ? `Lot ${code} already exists with another expiry, so this found lot can’t be added. Send it back and count it as 0, then count those units in a new round.`
      : `${taken.length} found lots use a code that already exists with another expiry, so they can’t be added. Send them back and count them as 0, then count those units in a new round.`,
    { lines: taken.length, lotCode: code });
  }
  const partial = roundIsPartial(session) || args.asPartial === true;
  if (session.scope.kind === 'branch' && !partial) {
    const items = await countPendingNewStock(ctx, session._id);
    if (items) {
      stockError('COUNT_NEW_STOCK', `${plural(items, 'item', 'items')} got stock after the count started. ${items === 1 ? 'Count it' : 'Count them'}, or approve it as a partial count.`, { items });
    }
  }
  const approval = await approvalFor(ctx, session, actor, access);
  if (approval.status === 'anotherLead') {
    const counted = `${approval.counted.lines}${approval.counted.atLeast ? '+' : ''}`;
    stockError('COUNT_APPROVER_COUNTED', `You counted ${counted} ${approval.counted.lines === 1 && !approval.counted.atLeast ? 'item' : 'items'} in this count, so another lead must approve it.`, { items: approval.counted.lines });
  }
  if (approval.status === 'ownerOnly') {
    stockError('COUNT_APPROVER_COUNTED', 'Every lead here counted in this count, so only the owner can approve it.', { items: approval.counted.lines, approver: 'owner' });
  }
  if (approval.status === 'confirmSelfApproval' && !args.confirmSelfApproval) {
    stockError('COUNT_SELF_APPROVAL', 'You counted in this count and you’re the only stock lead here. Confirm to approve it as self-approved.');
  }
  const now = Date.now();
  const postJobId = await ctx.scheduler.runAfter(0, internal.commerce.stockCount.postCountPage, { sessionId: session._id, cursor: '' });
  await ctx.db.patch(session._id, {
    state: 'posting', ...(partial ? { partial: true } : {}), approvedBy: actor.tokenIdentifier, approvedByLabel: actor.email, approvedAt: now,
    selfApproved: approval.selfApproval, postCursor: '', postJobId, lastActivityAt: now, revision: session.revision + 1,
  });
  // From posting on, the round takes no more new-stock lines.
  const marker = await stockRead(ctx, () => ctx.db.query('stockCountOpenRounds').withIndex('by_sessionId', q => q.eq('sessionId', session._id)).unique());
  if (marker) await ctx.db.patch(marker._id, { acceptsNewStock: false });
  await appendRecordHistory(ctx, {
    entityType: 'stockCount', entityId: session._id, actor: actor.email, kind: 'count_approved',
    after: { selfApproved: approval.selfApproval, partial, changed: session.totals.changed },
  });
  await key.save('count', session._id);
  return { sessionId, selfApproved: approval.selfApproval, partial };
}

/** A lead restarts a posting round whose last run failed (`restartPosting`). Every line posts at most once. */
export async function retryPostingRound(ctx: MutationCtx, actor: StaffActor, args: Round) {
  await requireCountAccess(ctx, actor, args.branchId, 'canLead');
  const session = await readCountSession(ctx, args.branchId, args.sessionId);
  if (session.state !== 'posting') stockError('COUNT_NOT_POSTING', 'This count isn’t posting now. Reload to see it.');
  await restartPosting(ctx, actor, session);
  return null;
}
