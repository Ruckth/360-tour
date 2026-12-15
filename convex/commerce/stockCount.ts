import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { internalMutation, readStockPolicy, staffMutation, staffQuery } from '../auth/model';
import { appendRecordHistory } from '../audit/model';
import { requireBranchAccess } from '../branches/model';
import {
  addFoundLotToCount, addItemToCount, cancelCountRound, COUNT_MAX_QUANTITY, COUNT_RECOUNT_DEFAULT, findCountLine, listCountRounds,
  prepareCountPage as prepareCountRoundPage, previewCountRound, readCountHeader, readCountItemLines, readCountLines, readCountStartOptions, resolveCountLine,
  retryPreparingRound, saveCountEntries, sendCountRound, startCountRound,
} from './private/stockCount';
import { stockError } from './private/stockLedger';
import { countEntryMode, countLineStatus, countScopeInput } from './stockValidators';

const selected = 'selectedBranch' as const;
const round = { branchId: v.id('branches'), sessionId: v.id('stockCountSessions') };
const countEntry = v.object({
  lineId: v.id('stockCountLines'), quantity: v.number(), mode: countEntryMode, clientKey: v.string(), expectedRevision: v.number(),
  matchSystem: v.optional(v.boolean()),
});

/** Count rounds at the branch, newest first. Any stock role. */
export const listCounts = staffQuery({
  capability: 'checkout', scope: selected,
  args: { branchId: v.id('branches'), paginationOpts: paginationOptsValidator },
  handler: (ctx, { branchId, paginationOpts }) => listCountRounds(ctx, ctx.staff, branchId, paginationOpts),
});

/** A round's header, totals and what the caller may do. Blind rounds leave out every system number. */
export const countSession = staffQuery({
  capability: 'checkout', scope: selected,
  args: round,
  handler: (ctx, { branchId, sessionId }) => readCountHeader(ctx, ctx.staff, branchId, sessionId),
});

/** The count sheet, paged by line status. Blind rounds leave out every system number, in every state. */
export const countLines = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...round, status: v.optional(countLineStatus), paginationOpts: paginationOptsValidator },
  handler: (ctx, args) => readCountLines(ctx, ctx.staff, args),
});

/** Every line of one item, wherever it sits in the sheet (a scanned item, the lot screen). Blind as countLines. */
export const countItemLines = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...round, variantId: v.id('productVariants') },
  handler: (ctx, args) => readCountItemLines(ctx, ctx.staff, args),
});

export const findCountItem = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...round, code: v.string() },
  handler: (ctx, args) => findCountLine(ctx, ctx.staff, args),
});

/** Before a lead starts: an open round at the branch, a rough line estimate, an empty bin. */
export const previewCountStart = staffQuery({
  capability: 'checkout', scope: selected,
  args: { branchId: v.id('branches'), scope: countScopeInput },
  handler: (ctx, { branchId, scope }) => previewCountRound(ctx, ctx.staff, branchId, scope),
});

/** The start sheet's choices for a lead: the branch's bins and the staff who may be named counters. */
export const countStartOptions = staffQuery({
  capability: 'checkout', scope: selected,
  args: { branchId: v.id('branches') },
  handler: (ctx, { branchId }) => readCountStartOptions(ctx, ctx.staff, branchId),
});

export const startCount = staffMutation({
  capability: 'checkout', scope: selected,
  args: {
    branchId: v.id('branches'), operationKey: v.string(), scope: countScopeInput,
    blind: v.optional(v.boolean()), counters: v.optional(v.array(v.id('staffGrants'))),
  },
  handler: (ctx, args) => startCountRound(ctx, ctx.staff, args),
});

/**
 * Saves up to 50 counts. Each result is `saved`, `conflict` (someone saved the line first) or `refused`
 * ({ code, message }: this line takes no count now); problems with the whole call throw.
 */
export const saveCounts = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...round, entries: v.array(countEntry) },
  handler: (ctx, { branchId, sessionId, entries }) => saveCountEntries(ctx, ctx.staff, branchId, sessionId, entries),
});

export const resolveCountConflict = staffMutation({
  capability: 'checkout', scope: selected,
  args: {
    ...round, lineId: v.id('stockCountLines'), choice: v.union(v.literal('add'), v.literal('use'), v.literal('keep')),
    quantity: v.number(), expectedRevision: v.number(), clientKey: v.string(),
  },
  handler: (ctx, args) => resolveCountLine(ctx, ctx.staff, args),
});

export const addCountItem = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...round, variantId: v.id('productVariants') },
  handler: (ctx, args) => addItemToCount(ctx, ctx.staff, args),
});

export const addFoundLot = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...round, variantId: v.id('productVariants'), code: v.string(), expiresAt: v.number() },
  handler: (ctx, args) => addFoundLotToCount(ctx, ctx.staff, args),
});

export const sendCountForReview = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...round, asPartial: v.optional(v.boolean()) },
  handler: (ctx, args) => sendCountRound(ctx, ctx.staff, args),
});

/** A lead restarts a round stuck in preparing (the header shows `prepareFailed`). Safe to repeat. */
export const retryCountPrepare = staffMutation({
  capability: 'checkout', scope: selected,
  args: round,
  returns: v.null(),
  handler: (ctx, args) => retryPreparingRound(ctx, ctx.staff, args),
});

export const cancelCount = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...round, reason: v.string() },
  returns: v.null(),
  handler: (ctx, args) => cancelCountRound(ctx, ctx.staff, args),
});

/** The owner's recount rule for one branch, in whole units (absent = 4). Rounds copy it when they start. */
export const setCountRule = staffMutation({
  capability: 'manageTeam', scope: selected,
  args: { branchId: v.id('branches'), units: v.number(), expectedRevision: v.number() },
  returns: v.number(),
  handler: async (ctx, { branchId, units, expectedRevision }) => {
    await requireBranchAccess(ctx, ctx.staff, branchId);
    if (!Number.isSafeInteger(units) || units < 1 || units > COUNT_MAX_QUANTITY) {
      stockError('INVALID_COUNT_RULE', 'Enter a whole number of units from 1 to 1,000,000.');
    }
    const current = await readStockPolicy(ctx, branchId);
    if ((current?.revision ?? 0) !== expectedRevision) stockError('STALE_STOCK_POLICY', 'This branch policy changed. Reload and try again.');
    const before = current?.countRecountUnits ?? COUNT_RECOUNT_DEFAULT;
    if (before === units) return expectedRevision;
    const values = { countRecountUnits: units, revision: expectedRevision + 1, changedBy: ctx.staff.tokenIdentifier, changedAt: Date.now() };
    if (current) await ctx.db.patch(current._id, values);
    else await ctx.db.insert('stockBranchPolicies', { ...values, branchId, directOrder: false, directReceipt: false });
    await appendRecordHistory(ctx, {
      entityType: 'stockBranchPolicy', entityId: branchId, actor: ctx.staff.email, kind: 'count_rule_changed',
      before: { countRecountUnits: before }, after: { countRecountUnits: units },
    });
    return values.revision;
  },
});

/** One scheduled page of a round in preparing (self-scheduling until every line exists). */
export const prepareCountPage = internalMutation({
  args: { sessionId: v.id('stockCountSessions'), cursor: v.string() },
  returns: v.null(),
  handler: (ctx, { sessionId, cursor }) => prepareCountRoundPage(ctx, sessionId, cursor),
});
