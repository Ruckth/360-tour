import { v } from 'convex/values';
import { AI_TASKS } from '../../aiTasks';
import type { StaffActor } from '../../auth/model';
import { canRunTask, type AnyStaffTask } from './task';

export { canRunTask, type AnyStaffTask, type StaffReadTool, type StaffTask, type TaskAnnotations, type TaskPreview, type TaskRun } from './task';

/** Every Ask AI task, as the engine, the chat and the menu use it. */
export const TASKS: readonly AnyStaffTask[] = AI_TASKS;

export function taskByKind(kind: string, tasks: readonly AnyStaffTask[] = TASKS) {
  return tasks.find(task => task.kind === kind);
}

/** What this person may prepare: each task's own capability, and owner role when it is owner-only. */
export function tasksFor(actor: Pick<StaffActor, 'capabilities' | 'role'>, tasks: readonly AnyStaffTask[] = TASKS) {
  return tasks.filter(task => canRunTask(task, actor));
}

/** The prepare endpoint's request: one member per task, each with that task's own args validator. */
export const staffTaskRequest = v.union(...AI_TASKS.map(task => v.object({ kind: v.literal(task.kind), args: task.args })));
