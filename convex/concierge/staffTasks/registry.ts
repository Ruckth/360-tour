import { v } from 'convex/values';
import type { StaffActor } from '../../auth/model';
import { canRunTask, type AnyStaffTask } from './task';
import { clearDuplicateSku } from './tasks/clearDuplicateSku';
import { changeCostMethodTask } from './tasks/changeCostMethod';
import { resumeWaitingEmail } from './tasks/resumeWaitingEmail';

export { canRunTask, type AnyStaffTask, type StaffReadTool, type StaffTask, type TaskAnnotations, type TaskPreview, type TaskRun } from './task';

/** Every Ask AI task. A new task is one entry here, its args member in staffTaskRequest, and its tests. */
export const TASKS: readonly AnyStaffTask[] = [
  resumeWaitingEmail,
  clearDuplicateSku,
  changeCostMethodTask,
];

export function taskByKind(kind: string, tasks: readonly AnyStaffTask[] = TASKS) {
  return tasks.find(task => task.kind === kind);
}

/** What this person may prepare: each task's own capability, and owner role when it is owner-only. */
export function tasksFor(actor: Pick<StaffActor, 'capabilities' | 'role'>, tasks: readonly AnyStaffTask[] = TASKS) {
  return tasks.filter(task => canRunTask(task, actor));
}

/** The prepare endpoint's request: one member per task, each with that task's own args validator. */
export const staffTaskRequest = v.union(
  v.object({ kind: v.literal(resumeWaitingEmail.kind), args: resumeWaitingEmail.args }),
  v.object({ kind: v.literal(clearDuplicateSku.kind), args: clearDuplicateSku.args }),
  v.object({ kind: v.literal(changeCostMethodTask.kind), args: changeCostMethodTask.args }),
);
