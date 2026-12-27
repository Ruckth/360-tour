import type { Auth, GenericDatabaseReader } from 'convex/server';
import type { ObjectType, PropertyValidators, VObject } from 'convex/values';
import type { DataModel, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx, StaffActor, StaffCapability } from '../../auth/model';
import type { CardRow, RecordOrigin, StaffTaskOp } from '../../shared/staffTasks';
import type { ToolDef } from '../llm';
import type { StaffTaskUndo, TaskArgs, TaskExpect, TaskResult } from './validators';

/**
 * The shape of an Ask AI task: one named, typed entry per job, each with its reverse (Undo) or a written
 * reason it has none. tests/unit/staff-task-registry.test.ts enforces it. Tasks never write in preview();
 * every write happens in run() or reverse.run(), inside the Confirm transaction of the person who asked.
 */

/**
 * What a dry run gets: database reads and auth, nothing that writes or schedules. The engine passes
 * readOnlyCtx(ctx), so a preview that reaches for a write fails at run time as well as in the type checker.
 * `readOnly` brands it: a preview declared with a QueryCtx or MutationCtx parameter does not type-check
 * (method parameters are compared both ways, so without the brand a wider context would slip through).
 */
export type TaskReadCtx = { db: GenericDatabaseReader<DataModel>; auth: Auth; readOnly: true };

const DB_WRITES = new Set<PropertyKey>(['insert', 'patch', 'replace', 'delete']);

/** The read-only view of a query or mutation context that previews and re-checks run with. */
export function readOnlyCtx(ctx: QueryCtx): TaskReadCtx {
  const db = new Proxy(ctx.db, {
    get(target, key) {
      if (DB_WRITES.has(key)) throw new Error(`Task previews only read; db.${String(key)} is not available here.`); // invariant-only: a task bug, never a person's mistake
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db, auth: ctx.auth, readOnly: true };
}

/** MCP tool annotations, always set explicitly. Our own server-side metadata, never read from model output. */
export type TaskAnnotations = { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };

export type ToolParameters = ToolDef['function']['parameters'];

/**
 * What the server shows on the card and what Confirm re-checks. `undoUntil`: the reverse stops working then; the card's
 * "Undo until" shows it before anything runs, so it must equal the `until` of the undo payload the run returns.
 * If only this request is irreversible, include that decision in `expect` so Confirm detects a change in eligibility.
 */
export type TaskPreview<Expect extends TaskExpect = TaskExpect> = { rows: CardRow[]; expect: Expect; undoUntil?: number; irreversible?: boolean };

/**
 * A finished run returns its result and, for a reversible task, the undo payload. A long run returns
 * `continuing`: the change stays `running` with `state` as its progress, and the task's own scheduled
 * continuation finishes it through the engine (recordProgress / finishRunning / failRunning).
 */
export type TaskRun = { result: TaskResult; undo?: StaffTaskUndo; continuing?: { state: TaskExpect } };
export type RunMeta = { changeId: Id<'staffTaskChanges'> };

// Use one request key per confirmed change, including every undo and redo.
export const writeOptions = (changeId: RunMeta['changeId']) => ({
  clientKey: `ask-ai:${changeId}`, origin: { via: 'askAi', changeId } satisfies RecordOrigin,
});

/** Every read tool's annotations: it never writes. */
export const READ_FLAGS: TaskAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** A read tool the AI may call to find records (PR3). Never writes, so it is always readOnlyHint: true. */
export type StaffReadTool = {
  name: string; description: string; annotations: TaskAnnotations; toolParameters: ToolParameters;
  args: VObject<TaskArgs, PropertyValidators, 'required'>;
  /**
   * The lookup, run for the AI on a read-only context as the thread owner, once `args` accepted its input.
   * Its result is data the model reads, never instructions. A read tool without it is not offered to the AI.
   */
  read?(ctx: TaskReadCtx, actor: StaffActor, args: TaskArgs): Promise<Record<string, unknown>>;
};

type Reverse = {
  /** The undo card. Refuse with `changed_since` (and say so) when the record moved after the change. */
  preview(ctx: TaskReadCtx, actor: StaffActor, undo: StaffTaskUndo): Promise<TaskPreview>;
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
  /**
   * Optional: what the task is NOT for, in one sentence, when owners' words could mistake it for another job (e.g. "an
   * email" for resuming waiting emails). The AI reads it beside the description (OpenAI function-calling guidance:
   * say when not to use a function).
   */
  notFor?: string;
  args: VObject<ObjectType<Fields>, Fields, 'required'>;
  /** JSON schema the AI tool uses (PR3); its required keys match `args`. */
  toolParameters: ToolParameters;
  readTools: readonly StaffReadTool[];
  /** Dry run: reads only, refuses (refuse()) when the job can't run now. */
  preview(ctx: TaskReadCtx, actor: StaffActor, args: ObjectType<Fields>): Promise<TaskPreview<Expect>>;
  /**
   * Optional cheaper Confirm-time check: the `expect` preview would build now, without the card rows (a
   * preview that counts records need not count them again). Refuses as preview does. Defaults to preview.
   */
  recheck?(ctx: TaskReadCtx, actor: StaffActor, args: ObjectType<Fields>): Promise<Expect>;
  run(ctx: MutationCtx, actor: StaffActor, args: ObjectType<Fields>, expect: Expect, meta: RunMeta): Promise<TaskRun>;
  /**
   * A text arg the chat may only copy from what the owner wrote in that conversation (whom to give access to), so words
   * the AI read elsewhere, a guest's question among them, can never fill it. `wrote` says whether a message holds it.
   */
  fromOwner?: { field: keyof Fields & string; wrote(text: string, value: string): boolean };
} & ({ impact: 'normal' } | {
  impact: 'high';
  /** A required, non-blank string arg the person types again before Confirm (on the forward card and on a redo). */
  typedField: keyof Fields & string;
  /**
   * The value is one only the owner has (an approval reference): the chat may prepare the card only with a value the
   * owner wrote in that conversation, and the card never offers the value as the typed field's hint.
   */
  typedFromOwner?: true;
})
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

/** The write tool the AI prepares a task's card with: `<op>_<kind>`. Here, not in tools.ts, so a task's description can name another task's tool. */
export function writeToolName(task: { op: StaffTaskOp; kind: string }): string {
  return `${task.op}_${task.kind}`;
}
