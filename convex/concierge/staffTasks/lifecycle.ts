import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../auth/model';
import { refuse } from '../../shared/refuse';
import { effectiveStatus, UNDO_WINDOW_MS, type CardRow, type UndoRefusal } from '../../shared/staffTasks';
import type { ChangeResolution, OutcomeKind, StaffTaskUndo, TaskExpect, TaskResult } from './validators';

/**
 * Change-row lifecycle writes shared by the engine and by tasks (a long task's continuation, a reverse that
 * refuses). No task registry here, so task files can import it without an import cycle.
 */

type Change = Doc<'staffTaskChanges'>;

/** The person-facing sentence for each undo refusal. The browser translates by code. */
export const UNDO_REFUSAL_MESSAGES: Record<UndoRefusal, string> = {
  not_allowed: 'Only the person who made this change or an owner can undo it.',
  not_done: 'This change did not run, so there is nothing to undo.',
  already_undone: 'This change was already undone. Undo the newest change instead.',
  irreversible: 'This change cannot be undone.',
  window_passed: 'It is too late to undo this change. Change it again by hand instead.',
  window_closed: 'The time to undo this change has passed. Change it again by hand instead.',
  changed_since: 'This record changed after the change was made. Open the record and check it before changing it again.',
};

/** For a task's reverse.preview: the record moved after the change, so the undo would overwrite newer work. */
export function refuseChangedSince(): never {
  refuse('changed_since', UNDO_REFUSAL_MESSAGES.changed_since);
}

type Unrun = 'cancelled' | 'expired' | 'stale' | 'failed' | 'replaced';

/** Ends a card that did not run (or stopped), with its reason key and the outcome the next AI turn reads. */
export async function resolveUnrun(ctx: MutationCtx, change: Change, status: Unrun, fields: {
  refusal?: string; cancelReason?: string; replacedBy?: Id<'staffTaskChanges'>; outcome?: OutcomeKind;
} = {}): Promise<ChangeResolution> {
  const at = Date.now();
  const { outcome = status, ...rest } = fields;
  await ctx.db.patch(change._id, { status, resolvedAt: at, ...rest, outcome: { kind: outcome, at, ...(fields.refusal ? { reason: fields.refusal } : {}) } });
  return { status, ...(fields.refusal ? { refusal: fields.refusal } : {}) };
}

/**
 * Marks a run done. A card that promised an undo must end with its payload: a reversible task that returns
 * none is a bug, so this throws and the whole Confirm (or continuation step) rolls back.
 */
export async function settle(ctx: MutationCtx, change: Pick<Change, '_id' | 'undoOf' | 'card' | 'createdAt'>, result: TaskResult, undo?: StaffTaskUndo) {
  if (change.card.undo.type !== 'irreversible' && !undo) {
    throw new Error('A reversible task finished without its undo payload.'); // invariant-only: a task bug; rolls the run back
  }
  const at = Date.now();
  // Recent uses the card's creation time. Confirm can be several minutes later.
  const undoUntil = undo?.until !== undefined && undo.until > change.createdAt + UNDO_WINDOW_MS ? undo.until : undefined;
  // An undo takes its original off, so its own undo puts it back; a redo (undo of an undo) puts the effect back in place.
  const original = change.undoOf ? await ctx.db.get(change.undoOf) : null;
  const undoPutsBack = original !== null && original.undoPutsBack === undefined;
  await ctx.db.patch(change._id, {
    status: 'confirmed', resolvedAt: at, result, ...(undo ? { undo } : {}), ...(undoUntil !== undefined ? { undoUntil } : {}),
    ...(undoPutsBack ? { undoPutsBack } : {}), outcome: { kind: 'confirmed', at },
  });
  // An undo marks what it reversed (whose own undo is then closed); undoing an undo (redo) marks the undo.
  if (change.undoOf) await ctx.db.patch(change.undoOf, { undoneBy: change._id, undoUntil: undefined, outcome: { kind: 'undone', at } });
}

/**
 * Closes a confirmed change's Undo from outside Ask AI: what it did was taken back another way (an operator command
 * cancelled the waiting cost method change), so an undo now would only meet `changed_since`. Its undo limit becomes now,
 * so the shared undo rule reads `window_passed` on the server, in the browser and in the AI's list, and it leaves the
 * open-undo index. Does nothing to a change that is not confirmed, was undone, or has no undo.
 */
export async function closeUndo(ctx: MutationCtx, changeId: Id<'staffTaskChanges'>) {
  const change = await ctx.db.get(changeId);
  if (!change?.undo || change.undoneBy || change.status !== 'confirmed') return;
  const at = Date.now();
  if (change.undo.until !== undefined && change.undo.until <= at) return;
  await ctx.db.patch(change._id, { undo: { ...change.undo, until: at }, undoUntil: undefined });
}

// ---------- Long runs: a task's own scheduled continuation reports through these ----------

/**
 * The running change a continuation step of task `kind` belongs to, or null when the step is not this
 * task's or is stale (done, failed or already taken). A step that arrives after the change stalled (no
 * progress for RUN_STALL_MS) stores it as failed, as it already reads, and stops.
 */
export async function runningStep(ctx: MutationCtx, changeId: Id<'staffTaskChanges'>, step: number, kind: string) {
  const change = await ctx.db.get(changeId);
  if (change?.kind !== kind || change.status !== 'running' || change.progress?.step !== step) return null;
  if (effectiveStatus(change, Date.now()) === 'failed') {
    await failRunning(ctx, change, 'stalled');
    return null;
  }
  return change;
}

/** Saves progress and returns the next step number for the continuation to carry. */
export async function recordProgress(ctx: MutationCtx, change: Change, progress: { rows: CardRow[]; state: TaskExpect }) {
  const step = (change.progress?.step ?? 0) + 1;
  await ctx.db.patch(change._id, { progress: { step, updatedAt: Date.now(), ...progress } });
  return step;
}

export async function finishRunning(ctx: MutationCtx, change: Change, { result, undo }: { result: TaskResult; undo?: StaffTaskUndo }) {
  await ctx.db.patch(change._id, { progress: change.progress && { ...change.progress, updatedAt: Date.now(), rows: result.rows } });
  await settle(ctx, change, result, undo);
}

export async function failRunning(ctx: MutationCtx, change: Change, reason: string) {
  return await resolveUnrun(ctx, change, 'failed', { refusal: reason });
}

