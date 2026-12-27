/**
 * What a module's own Ask AI job is written with (`convex/<module>/aiTasks.ts` and `private/aiTasks/`). It reaches no other
 * module, and a job imports it instead of ./model, which reaches every job. Ask AI finds the jobs through convex/aiTasks.ts.
 */
export {
  canRunTask, defineStaffTask, READ_FLAGS, readOnlyCtx, writeOptions, writeToolName,
  type RunMeta, type StaffReadTool, type TaskPreview, type TaskReadCtx,
} from './staffTasks/task';
export { failRunning, finishRunning, recordProgress, refuseChangedSince, runningStep, UNDO_REFUSAL_MESSAGES } from './staffTasks/lifecycle';
export { createdRecord } from './staffTasks/createdRecord';
export { choice, count, date, money, storedId, text } from './staffTasks/cardValues';
export type { StaffTaskUndo, TaskExpect } from './staffTasks/validators';
export { scrubValue } from './metrics';
