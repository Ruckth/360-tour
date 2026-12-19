import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../auth/model';
import { refuse } from '../../shared/refuse';
import type { CardRow, StaffTaskStatus, UndoRefusal } from '../../shared/staffTasks';
import type { OutcomeKind, StaffTaskUndo, TaskExpect, TaskResult } from './validators';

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
  changed_since: 'This record changed after the change was made. Open the record and check it before changing it again.',
};

/** For a task's reverse.preview: the record moved after the change, so the undo would overwrite newer work. */
export function refuseChangedSince(): never {
  refuse('changed_since', UNDO_REFUSAL_MESSAGES.changed_since);
}

type Unrun = 'cancelled' | 'expired' | 'stale' | 'failed' | 'replaced';
export type ChangeResolution = { status: StaffTaskStatus; replayed?: true; refusal?: string; result?: TaskResult };

/** Ends a card that did not run (or stopped), with its reason key and the outcome the next AI turn reads. */
export async function resolveUnrun(ctx: MutationCtx, change: Change, status: Unrun, fields: {
  refusal?: string; cancelReason?: string; replacedBy?: Id<'staffTaskChanges'>; outcome?: OutcomeKind;
} = {}): Promise<ChangeResolution> {
  const at = Date.now();
  const { outcome = status, ...rest } = fields;
  await ctx.db.patch(change._id, { status, resolvedAt: at, ...rest, outcome: { kind: outcome, at, ...(fields.refusal ? { reason: fields.refusal } : {}) } });
  return { status, ...(fields.refusal ? { refusal: fields.refusal } : {}) };
}

export async function settle(ctx: MutationCtx, change: Pick<Change, '_id' | 'undoOf'>, result: TaskResult, undo?: StaffTaskUndo) {
  const at = Date.now();
  await ctx.db.patch(change._id, { status: 'confirmed', resolvedAt: at, result, ...(undo ? { undo } : {}), outcome: { kind: 'confirmed', at } });
  // An undo marks what it reversed; undoing an undo (redo) marks the undo.
  if (change.undoOf) await ctx.db.patch(change.undoOf, { undoneBy: change._id, outcome: { kind: 'undone', at } });
}

// ---------- Long runs: a task's own scheduled continuation reports through these ----------

/** The running change a continuation step belongs to, or null when that step is stale (done, failed or already taken). */
export async function runningStep(ctx: QueryCtx, changeId: Id<'staffTaskChanges'>, step: number) {
  const change = await ctx.db.get(changeId);
  return change?.status === 'running' && change.progress?.step === step ? change : null;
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

