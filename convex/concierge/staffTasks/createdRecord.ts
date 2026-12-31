import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../auth/model';
import { refuse } from '../../shared/refuse';
import type { CardRow } from '../../shared/staffTasks';
import { choice, storedId } from './cardValues';
import { refuseChangedSince } from './lifecycle';
import { readOnlyCtx, type StaffTask, type TaskReadCtx } from './task';
import type { StaffTaskUndo, TaskExpect } from './validators';

type Table = 'dateBlocks' | 'staffTimeOff';
type Reverse = NonNullable<StaffTask['reverse']>;

/**
 * Undo and redo for a task whose whole change is one new record: the undo removes exactly that record while it is
 * unchanged, the redo makes the same one again under the same checks. `Subject` is what the record is about (a villa, a person).
 */
export function createdRecord<T extends Table, Fields extends Record<string, string | number>, Subject>(task: {
  table: T;
  /** The record's fields from a stored payload; null when they are not this task's. */
  parse(ctx: Pick<TaskReadCtx, 'db'>, stored: Record<string, unknown>): Fields | null;
  snapshot(record: Doc<T>): Record<string, unknown>;
  /** Refuses when the record could not be made now. */
  review(ctx: TaskReadCtx, fields: Fields): Promise<Subject>;
  /** The subject with no checks, for removing. */
  subject(ctx: TaskReadCtx, fields: Fields): Promise<Subject | null>;
  create(ctx: MutationCtx, email: string, subject: Subject, fields: Fields): Promise<Id<T>>;
  remove(ctx: MutationCtx, email: string, record: Doc<T>): Promise<void>;
  /** The card's rows; the first one names the subject and is repeated on the result. */
  rows(subject: Subject | null, fields: Fields): [CardRow, ...CardRow[]];
  /** The row saying whether the record is there: its label, and its choice when it is. */
  state: { label: CardRow['label']; made: string };
  expect(fields: Fields, subject: Subject | null): TaskExpect;
}) {
  type Step = { action: 'remove' | 'add'; id: string; fields: Fields };
  // The record has no revision: an undo compares its fields instead.
  const undoOf = ({ action, id, fields }: Step): StaffTaskUndo =>
    ({ type: 'fields', targets: [{ table: task.table, id, revisionAfter: 0, before: { action, ...fields } }] });

  function readStep(ctx: Pick<TaskReadCtx, 'db'>, undo: StaffTaskUndo): Step {
    const target = undo.type === 'fields' && undo.targets.length === 1 && undo.targets[0].table === task.table ? undo.targets[0] : undefined;
    const action = target?.before.action;
    const fields = target && task.parse(ctx, target.before);
    if (!target || !fields || (action !== 'remove' && action !== 'add')) refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
    return { action, id: target.id, fields };
  }

  async function reviewStep(ctx: TaskReadCtx, undo: StaffTaskUndo) {
    const step = readStep(ctx, undo);
    if (step.action === 'add') return { ...step, action: step.action, subject: await task.review(ctx, step.fields) };
    const record = await ctx.db.get(storedId(ctx, task.table, step.id));
    const now = record && task.snapshot(record);
    if (!record || !now || Object.entries(step.fields).some(([key, value]) => now[key] !== value)) refuseChangedSince();
    return { ...step, action: step.action, subject: await task.subject(ctx, step.fields), record };
  }

  const stateRow = (present: boolean): CardRow => ({ label: task.state.label, value: choice(present ? task.state.made : 'removed') });
  const outcome = (subject: Subject | null, step: Step) =>
    ({ result: { rows: [task.rows(subject, step.fields)[0], stateRow(step.action === 'remove')] }, undo: undoOf(step) });

  const reverse: Reverse = {
    async preview(ctx, _actor, undo) {
      const step = await reviewStep(ctx, undo);
      const state = step.action === 'remove' ? { ...stateRow(false), before: choice(task.state.made) } : stateRow(true);
      return { rows: [...task.rows(step.subject, step.fields), state], expect: { action: step.action, ...task.expect(step.fields, step.subject) } };
    },
    async run(ctx, actor, undo) {
      const step = await reviewStep(readOnlyCtx(ctx), undo);
      if (step.action === 'remove') {
        await task.remove(ctx, actor.email, step.record);
        return outcome(step.subject, { action: 'add', id: step.id, fields: step.fields });
      }
      const id = await task.create(ctx, actor.email, step.subject, step.fields);
      return outcome(step.subject, { action: 'remove', id, fields: step.fields });
    },
  };

  return {
    reverse,
    /** Makes the record, checked again inside the Confirm transaction. */
    async make(ctx: MutationCtx, email: string, fields: Fields) {
      const subject = await task.review(readOnlyCtx(ctx), fields);
      const id = await task.create(ctx, email, subject, fields);
      return outcome(subject, { action: 'remove', id, fields });
    },
  };
}
