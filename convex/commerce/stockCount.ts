import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { internalMutation, staffMutation, staffQuery } from '../auth/model';
import { requireBranchAccess } from '../branches/model';
import { payMonthClosed } from '../services/model';
import { COUNT_RECOUNT_DEFAULT } from '../shared/commerce/stockCount';
import {
  addFoundLotToCount, addItemToCount, cancelCountRound, COUNT_MAX_QUANTITY, findCountLine, listCountRounds,
  previewCountRound, readCountHeader, readCountItemLines, readItemsInOpenCount, readCountLines, readCountStartOptions, resolveCountLine,
  retryPreparingRound, saveCountEntries, sendCountRound, startCountRound,
} from './private/stockCount';
import { prepareCountPage as prepareCountRoundPage } from './private/stockCountPrepare';
import { postCountPage as postCountRoundPage } from './private/stockCountPosting';
import {
  approveCountRound, readCountDating, readCountPostedChanges, readCountPostingNotes, readCountApproval, readCountReview, readCountReviewLines, readCountSalesWindow,
  retryPostingRound, sendLinesBack, setLineReasons,
} from './private/stockCountReview';
import { readPolicyForSave, writeStockPolicy } from './private/stockAccess';
import { stockError } from './private/stockLedger';
import { countEntryMode, countLineStatus, countSalesMode, countScopeInput } from './stockValidators';

const selected = 'selectedBranch' as const;
const round = { branchId: v.id('branches'), sessionId: v.id('stockCountSessions') };
const countEntry = v.object({
  lineId: v.id('stockCountLines'), quantity: v.number(), mode: countEntryMode, clientKey: v.string(), expectedRevision: v.number(),
  matchSystem: v.optional(v.boolean()),
  /** Takes the counter's own count back to not counted (`quantity` 0). */
  clear: v.optional(v.boolean()),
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
  args: { ...round, status: v.optional(countLineStatus), mine: v.optional(v.boolean()), paginationOpts: paginationOptsValidator },
  handler: (ctx, args) => readCountLines(ctx, ctx.staff, args),
});

/** Every line of one item, wherever it sits in the sheet (a scanned item, the lot screen). Blind as countLines. */
export const countItemLines = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...round, variantId: v.id('productVariants') },
  handler: (ctx, args) => readCountItemLines(ctx, ctx.staff, args),
});

/** The items of a quick count that the branch's open round already holds. Receivers only, as the quick count itself. */
export const itemsInOpenCount = staffQuery({
  capability: 'checkout', scope: selected,
  args: { branchId: v.id('branches'), variantIds: v.array(v.id('productVariants')) },
  returns: v.union(v.null(), v.object({
    sessionId: v.id('stockCountSessions'), scopeLabel: v.string(), variantIds: v.array(v.id('productVariants')),
  })),
  handler: (ctx, { branchId, variantIds }) => readItemsInOpenCount(ctx, ctx.staff, branchId, variantIds),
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

/** The start sheet's choices for a lead: the branch's bins, the staff who may be named counters and the leads a paused till names. */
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
    /** Keep selling (default) or pause the till for the round's items until it is posted or cancelled. */
    salesMode: v.optional(countSalesMode),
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
    const current = await readPolicyForSave(ctx, branchId, expectedRevision);
    const before = current?.countRecountUnits ?? COUNT_RECOUNT_DEFAULT;
    if (before === units) return expectedRevision;
    return await writeStockPolicy(ctx, {
      branchId, current, actor: ctx.staff, values: { countRecountUnits: units },
      history: { kind: 'count_rule_changed', before: { countRecountUnits: before }, after: { countRecountUnits: units } },
    });
  },
});

/** One scheduled page of a round in preparing (self-scheduling until every line exists). */
export const prepareCountPage = internalMutation({
  args: { sessionId: v.id('stockCountSessions'), cursor: v.string() },
  returns: v.null(),
  handler: (ctx, { sessionId, cursor }) => prepareCountRoundPage(ctx, sessionId, cursor),
});

// ── Review, approval and posting (leads and the owner) ───────────────────

/** The review header once a round is sent: totals in units, what blocks approval, the approver's state, posting progress. */
export const countReview = staffQuery({
  capability: 'checkout', scope: selected,
  args: round,
  handler: (ctx, args) => readCountReview(ctx, ctx.staff, args),
});

/** At approval of a count made in an earlier month: which date it can get. Null when there's nothing to ask. */
export const countDating = staffQuery({
  capability: 'checkout', scope: selected,
  args: round,
  handler: (ctx, args) => readCountDating(ctx, ctx.staff, args, month => payMonthClosed(ctx, month)),
});

/** For the Counts list's card: whether this person may approve the round (`countReview`'s own rule). */
export const countApproval = staffQuery({
  capability: 'checkout', scope: selected,
  args: round,
  handler: (ctx, args) => readCountApproval(ctx, ctx.staff, args),
});

/** Changed lines with their system numbers, first counts and live stock after posting, paged. */
export const countReviewLines = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...round, paginationOpts: paginationOptsValidator },
  handler: (ctx, args) => readCountReviewLines(ctx, ctx.staff, args),
});

/** Lines posting skipped or posted differently, changed or not, paged. Leads and the owner. */
export const countPostingNotes = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...round, paginationOpts: paginationOptsValidator },
  handler: (ctx, args) => readCountPostingNotes(ctx, ctx.staff, args),
});

/** The movements a round posted, for anyone who may read it (the owner needs no stock grant); blind rounds to leads only. */
export const countPostedChanges = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...round, paginationOpts: paginationOptsValidator },
  handler: (ctx, args) => readCountPostedChanges(ctx, ctx.staff, args),
});

/** Sales and room bills of the round's items since it started, newest first, each before or after its count. */
export const countSalesWindow = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...round, paginationOpts: paginationOptsValidator },
  handler: (ctx, args) => readCountSalesWindow(ctx, ctx.staff, args),
});

export const sendBackForRecount = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...round, lineIds: v.array(v.id('stockCountLines')), assignee: v.optional(v.id('staffGrants')), expectedRevision: v.number() },
  handler: (ctx, args) => sendLinesBack(ctx, ctx.staff, args),
});

export const setCountReasons = staffMutation({
  capability: 'checkout', scope: selected,
  args: {
    ...round,
    entries: v.array(v.object({ lineId: v.id('stockCountLines'), reasonCode: v.string(), note: v.optional(v.string()), expectedRevision: v.number() })),
  },
  handler: (ctx, args) => setLineReasons(ctx, ctx.staff, args),
});

export const approveCount = staffMutation({
  capability: 'checkout', scope: selected,
  args: {
    ...round, operationKey: v.string(), expectedRevision: v.number(),
    confirmSelfApproval: v.optional(v.boolean()), asPartial: v.optional(v.boolean()),
    /** Date lines counted in an earlier month the day they were counted (`countDating`); left out: today. */
    dateAsCounted: v.optional(v.boolean()),
  },
  handler: (ctx, args) => approveCountRound(ctx, ctx.staff, args),
});

/** A lead restarts a round stuck in posting from its current page. Safe to repeat: every line posts once. */
export const retryCountPosting = staffMutation({
  capability: 'checkout', scope: selected,
  args: round,
  returns: v.null(),
  handler: (ctx, args) => retryPostingRound(ctx, ctx.staff, args),
});

/** One scheduled posting page of an approved round (self-scheduling until every line is handled). */
export const postCountPage = internalMutation({
  args: { sessionId: v.id('stockCountSessions'), cursor: v.string() },
  returns: v.null(),
  handler: (ctx, { sessionId, cursor }) => postCountRoundPage(ctx, sessionId, cursor, month => payMonthClosed(ctx, month)),
});
