import { v } from 'convex/values';
import type { StaffActor } from '../../auth/model';
import { canRunTask, type AnyStaffTask } from './task';
import { clearDuplicateSku } from './tasks/clearDuplicateSku';
import { changeCostMethodTask } from './tasks/changeCostMethod';
import { resumeWaitingEmail } from './tasks/resumeWaitingEmail';
import { createCoupon } from './tasks/createCoupon';
import { changeCoupon } from './tasks/changeCoupon';
import { recordAdSpend } from './tasks/recordAdSpend';
import { makeTrackingLink } from './tasks/makeTrackingLink';
import { requestStock } from './tasks/requestStock';
import { setReorderPointTask } from './tasks/setReorderPoint';
import { draftTransfer } from './tasks/draftTransfer';
import { teachAnswer } from './tasks/teachAnswer';
import { blockVillaDates } from './tasks/blockVillaDates';
import { recordTimeOff } from './tasks/recordTimeOff';

export { canRunTask, type AnyStaffTask, type StaffReadTool, type StaffTask, type TaskAnnotations, type TaskPreview, type TaskRun } from './task';

/** Every Ask AI task. A new task is one entry here, its args member in staffTaskRequest, and its tests. */
export const TASKS: readonly AnyStaffTask[] = [
  resumeWaitingEmail,
  createCoupon,
  changeCoupon,
  recordAdSpend,
  makeTrackingLink,
  clearDuplicateSku,
  changeCostMethodTask,
  requestStock,
  setReorderPointTask,
  draftTransfer,
  teachAnswer,
  blockVillaDates,
  recordTimeOff,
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
  v.object({ kind: v.literal(createCoupon.kind), args: createCoupon.args }),
  v.object({ kind: v.literal(changeCoupon.kind), args: changeCoupon.args }),
  v.object({ kind: v.literal(recordAdSpend.kind), args: recordAdSpend.args }),
  v.object({ kind: v.literal(makeTrackingLink.kind), args: makeTrackingLink.args }),
  v.object({ kind: v.literal(clearDuplicateSku.kind), args: clearDuplicateSku.args }),
  v.object({ kind: v.literal(changeCostMethodTask.kind), args: changeCostMethodTask.args }),
  v.object({ kind: v.literal(requestStock.kind), args: requestStock.args }),
  v.object({ kind: v.literal(setReorderPointTask.kind), args: setReorderPointTask.args }),
  v.object({ kind: v.literal(draftTransfer.kind), args: draftTransfer.args }),
  v.object({ kind: v.literal(teachAnswer.kind), args: teachAnswer.args }),
  v.object({ kind: v.literal(blockVillaDates.kind), args: blockVillaDates.args }),
  v.object({ kind: v.literal(recordTimeOff.kind), args: recordTimeOff.args }),
);
