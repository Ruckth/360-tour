import type { ObjectType, PropertyValidators, VObject } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx, StaffActor, StaffCapability } from '../../auth/model';
import type { CardRow, StaffTaskOp } from '../../shared/staffTasks';
import type { ToolDef } from '../llm';
import type { StaffTaskUndo, TaskArgs, TaskExpect, TaskResult } from './validators';

/**
 * The shape of an Ask AI task: one named, typed entry per job, each with its reverse (Undo) or a written
 * reason it has none. tests/unit/staff-task-registry.test.ts enforces it. Tasks never write in preview();
 * every write happens in run() or reverse.run(), inside the Confirm transaction of the person who asked.
 */

/** MCP tool annotations, always set explicitly. Our own server-side metadata, never read from model output. */
export type TaskAnnotations = { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };

export type ToolParameters = ToolDef['function']['parameters'];

/** What the server shows on the card and what Confirm re-checks. `undoUntil`: the reverse stops working then. */
export type TaskPreview<Expect extends TaskExpect = TaskExpect> = { rows: CardRow[]; expect: Expect; undoUntil?: number };

/**
 * A finished run returns its result and, for a reversible task, the undo payload. A long run returns
 * `continuing`: the change stays `running` with `state` as its progress, and the task's own scheduled
 * continuation finishes it through the engine (recordProgress / finishRunning / failRunning).
 */
export type TaskRun = { result: TaskResult; undo?: StaffTaskUndo; continuing?: { state: TaskExpect } };
export type RunMeta = { changeId: Id<'staffTaskChanges'> };

/** A read tool the AI may call to find records (PR3). Never writes, so it is always readOnlyHint: true. */
export type StaffReadTool = {
  name: string; description: string; annotations: TaskAnnotations; toolParameters: ToolParameters;
  args: VObject<TaskArgs, PropertyValidators, 'required'>;
};

type Reverse = {
  /** The undo card. Refuse with `changed_since` (and say so) when the record moved after the change. */
  preview(ctx: QueryCtx, actor: StaffActor, undo: StaffTaskUndo): Promise<TaskPreview>;
  /** Puts the before-values back and returns the payload that reverses the undo (redo). */
  run(ctx: MutationCtx, actor: StaffActor, undo: StaffTaskUndo, expect: TaskExpect, meta: RunMeta): Promise<{ result: TaskResult; undo: StaffTaskUndo }>;
};

export type StaffTask<Fields extends PropertyValidators = PropertyValidators, Expect extends TaskExpect = TaskExpect> = {
  /** Stable, tool-safe id (^[a-z][a-z0-9_]{2,40}$). */
  kind: string;
  op: StaffTaskOp;
  capability: StaffCapability;
  ownerOnly: boolean;
  annotations: TaskAnnotations;
  /** Whether the AI chat may prepare this card. openWorldHint tasks are never offered to the AI. */
  offeredToAi: boolean;
  /** What the AI reads about the task (PR3). */
  description: string;
  args: VObject<ObjectType<Fields>, Fields, 'required'>;
  /** JSON schema the AI tool uses (PR3); its required keys match `args`. */
  toolParameters: ToolParameters;
  readTools: readonly StaffReadTool[];
  /** Dry run: reads only, refuses (refuse()) when the job can't run now. */
  preview(ctx: QueryCtx, actor: StaffActor, args: ObjectType<Fields>): Promise<TaskPreview<Expect>>;
  run(ctx: MutationCtx, actor: StaffActor, args: ObjectType<Fields>, expect: Expect, meta: RunMeta): Promise<TaskRun>;
} & ({ impact: 'normal' } | { impact: 'high'; typedField: keyof Fields & string })
  & ({ reverse: Reverse; irreversible?: never } | { irreversible: string; reverse?: never });

/** A task in a list of different tasks. Each entry was checked against its own StaffTask<F, E> by defineStaffTask. */
export type AnyStaffTask = StaffTask<PropertyValidators, TaskExpect>;

/** Keeps each task's own args and expect types while it is written. */
export function defineStaffTask<Fields extends PropertyValidators, Expect extends TaskExpect>(task: StaffTask<Fields, Expect>) {
  return task;
}

/** Whether this person may prepare and confirm the task: its own capability, and owner role when owner-only. */
export function canRunTask(task: Pick<AnyStaffTask, 'capability' | 'ownerOnly'>, actor: Pick<StaffActor, 'capabilities' | 'role'>) {
  return actor.capabilities[task.capability] && (!task.ownerOnly || actor.role === 'owner');
}
