import { v, type Infer } from 'convex/values';
import { stockCostMethod } from '../../shared/commerce/stockCost';
import { cardRow, staffTaskOp, staffTaskStatus, undoLine, undoRole } from '../../shared/staffTasks';

export { cardRow, cardValue, staffTaskOp, staffTaskStatus, undoLine } from '../../shared/staffTasks';

/**
 * Stored Ask AI shapes. Each task's own validator checks its args (at prepare and again at Confirm), so the
 * stored form is a flat record of plain values: a task never stores nested objects, documents or secrets.
 */
export const taskFieldValue = v.union(v.null(), v.boolean(), v.number(), v.string(), v.array(v.union(v.string(), v.number())));
export type TaskFieldValue = Infer<typeof taskFieldValue>;
export const taskArgs = v.record(v.string(), taskFieldValue);
export type TaskArgs = Infer<typeof taskArgs>;
/** What the preview saw (revisions, expected values). Confirm re-runs the preview and refuses if it differs. */
export const taskExpect = v.record(v.string(), taskFieldValue);
export type TaskExpect = Infer<typeof taskExpect>;

/**
 * How to reverse a confirmed change. `fields`: per record, its revision right after the change and the
 * before-values of only the fields the change touched; plus any ids it created, and the last moment
 * the undo is possible. New kinds of reversal add a member here.
 */
export const undoTarget = v.object({
  table: v.string(), id: v.string(), revisionAfter: v.number(),
  before: v.record(v.string(), taskFieldValue),
});
export const staffTaskUndo = v.union(
  v.object({
    type: v.literal('fields'),
    targets: v.array(undoTarget),
    createdIds: v.optional(v.array(v.string())),
    until: v.optional(v.number()),
  }),
  /**
   * A stock cost method change (tasks/changeCostMethod.ts): `cancel` takes the waiting change back (the undo), `reapply`
   * records it again (the redo). Either works only until the change starts (`until` = its effective date).
   */
  v.object({
    type: v.literal('costMethodChange'),
    action: v.union(v.literal('cancel'), v.literal('reapply')),
    from: stockCostMethod, to: stockCostMethod, effectiveAt: v.number(), approvalRef: v.string(), reason: v.string(),
    until: v.number(),
  }),
);
export type StaffTaskUndo = Infer<typeof staffTaskUndo>;

/** What Confirm runs: the task forward with its args, or the task's reverse with a stored undo payload. */
export const changeInput = v.union(
  v.object({ direction: v.literal('forward'), args: taskArgs }),
  v.object({ direction: v.literal('reverse'), undo: staffTaskUndo }),
);
export type ChangeInput = Infer<typeof changeInput>;

export const changeCard = v.object({
  rows: v.array(cardRow),
  undo: undoLine,
  /** High impact: the label of the row whose value must be typed before Confirm turns on. */
  typedLabel: v.optional(v.string()),
  /**
   * A redo card of a high-impact task: the value to type again, from the forward change it puts back (a forward card
   * reads it from its own args). Confirm works it out again from the chain and never trusts this copy.
   */
  typedValue: v.optional(v.string()),
});
export type ChangeCard = Infer<typeof changeCard>;

export const taskResult = v.object({ rows: v.array(cardRow) });
export type TaskResult = Infer<typeof taskResult>;

/** A long task's progress. `state` is the task's own continuation data (cursor, bounds); never sent to the browser. */
export const changeProgress = v.object({
  step: v.number(), updatedAt: v.number(), rows: v.array(cardRow),
  state: v.record(v.string(), taskFieldValue),
});
export type ChangeProgress = Infer<typeof changeProgress>;

/** What happened to a card, for the next AI turn (outcomeNote) and the card's receipt. `reason` is a key. */
export const outcomeKind = v.union(
  v.literal('shown'), v.literal('running'), v.literal('confirmed'), v.literal('cancelled'), v.literal('expired'),
  v.literal('stale'), v.literal('failed'), v.literal('replaced'), v.literal('edited'), v.literal('undone'),
);
export type OutcomeKind = Infer<typeof outcomeKind>;
export const changeOutcome = v.object({ kind: outcomeKind, reason: v.optional(v.string()), at: v.number() });
export type ChangeOutcome = Infer<typeof changeOutcome>;

export const changeSource = v.union(v.literal('menu'), v.literal('assistant'));

export const staffTaskChangeFields = {
  threadId: v.optional(v.id('staffAssistantThreads')),
  kind: v.string(),
  op: staffTaskOp,
  source: changeSource,
  input: changeInput,
  expect: taskExpect,
  /** SHA-256 hex of canonical JSON of { kind, input, expect, undoOf }; Confirm recomputes it from the stored row. */
  argsDigest: v.string(),
  card: changeCard,
  requesterTokenIdentifier: v.string(),
  requesterEmail: v.string(),
  status: staffTaskStatus,
  createdAt: v.number(),
  expiresAt: v.number(),
  claimedAt: v.optional(v.number()),
  resolvedAt: v.optional(v.number()),
  /** Key for stale / expired / failed, e.g. changed_since, inbound_off, digest_mismatch. */
  refusal: v.optional(v.string()),
  cancelReason: v.optional(v.string()),
  outcome: changeOutcome,
  result: v.optional(taskResult),
  progress: v.optional(changeProgress),
  undo: v.optional(staffTaskUndo),
  /**
   * The undo payload's own limit (`undo.until`), copied here only when it reaches past the 30-day list (more than 30 days
   * after card creation), so `by_undoPutsBack_and_undoUntil` finds it while it is open; cleared when the change is undone or
   * its undo is closed (closeUndo).
   */
  undoUntil: v.optional(v.number()),
  /**
   * Set on a change that took another one off (an undo): its own undo puts that change back (a redo). The open-undo
   * read lists changes whose effect is in place first, so redos left open can never crowd them out.
   */
  undoPutsBack: v.optional(v.literal(true)),
  undoOf: v.optional(v.id('staffTaskChanges')),
  undoneBy: v.optional(v.id('staffTaskChanges')),
  replacedBy: v.optional(v.id('staffTaskChanges')),
  editedFrom: v.optional(v.id('staffTaskChanges')),
};

// ---------- What the owner endpoints return (their `returns` validators) ----------

/**
 * The browser's view of one change (changes.ts `get` and `recent`). Only these fields leave the server: no
 * identity token, email, digest, undo payload or continuation state. `requesterName`: who asked, by display
 * name. `args`: a forward card's stored args (null on an undo card). `typed`: a high-impact card's
 * typed-confirmation spec. `undo`: whether, and until when, a confirmed change can be reversed. `undoChain`: the
 * shared undoChainState of its undoOf / undoneBy links (its own role, the newest undo or redo, whether its effect is
 * in place), so a change a redo put back never reads "Undone".
 */
export const changeViewValidator = v.object({
  _id: v.id('staffTaskChanges'),
  _creationTime: v.number(),
  threadId: v.optional(v.id('staffAssistantThreads')),
  kind: v.string(),
  op: staffTaskOp,
  source: changeSource,
  card: changeCard,
  args: v.union(taskArgs, v.null()),
  // hideHint: the task's value is one only the owner has (an approval reference), so the field never shows it as a hint.
  typed: v.union(v.object({ labelKey: v.string(), expected: v.string(), hideHint: v.optional(v.literal(true)) }), v.null()),
  status: staffTaskStatus,
  createdAt: v.number(),
  expiresAt: v.number(),
  claimedAt: v.optional(v.number()),
  resolvedAt: v.optional(v.number()),
  refusal: v.optional(v.string()),
  cancelReason: v.optional(v.string()),
  outcome: changeOutcome,
  result: v.optional(taskResult),
  progress: v.optional(v.object({ step: v.number(), updatedAt: v.number(), rows: v.array(cardRow) })),
  undoOf: v.optional(v.id('staffTaskChanges')),
  undoneBy: v.optional(v.id('staffTaskChanges')),
  replacedBy: v.optional(v.id('staffTaskChanges')),
  editedFrom: v.optional(v.id('staffTaskChanges')),
  requesterName: v.union(v.string(), v.null()),
  mine: v.boolean(),
  undo: v.union(v.object({ until: v.optional(v.number()) }), v.null()),
  undoChain: v.object({
    role: v.union(undoRole, v.null()),
    latest: v.union(v.object({ changeId: v.id('staffTaskChanges'), role: undoRole }), v.null()),
    inPlace: v.boolean(),
  }),
});
export type ChangeView = Infer<typeof changeViewValidator>;

/** A card prepare or prepareUndo stored: its id, when it expires, and what it shows. */
export const preparedCardValidator = v.object({ changeId: v.id('staffTaskChanges'), expiresAt: v.number(), card: changeCard });

/** What Confirm and Cancel did. `replayed`: the card was already resolved, so nothing ran this time. */
export const changeResolutionValidator = v.object({
  status: staffTaskStatus,
  replayed: v.optional(v.literal(true)),
  refusal: v.optional(v.string()),
  result: v.optional(taskResult),
});
export type ChangeResolution = Infer<typeof changeResolutionValidator>;
