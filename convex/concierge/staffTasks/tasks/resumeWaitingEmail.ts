import { v } from 'convex/values';
import { internal } from '../../../_generated/api';
import { internalMutation, maintenancePaused } from '../../../auth/model';
import { countWaitingEmail, emailInboundEnabled, resumeWaitingEmailBatch } from '../../../messaging/model';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import { failRunning, finishRunning, recordProgress, runningStep } from '../lifecycle';
import { defineStaffTask } from '../task';

/**
 * Pilot task: restart inbound emails left waiting while inbound email was off or maintenance was on.
 * The same helper backs the operator command messaging/staffInbox:resumePendingEmail. Long resumes run
 * in pages of 50 through the scheduler, each page's fetches spaced out and the next page after a gap;
 * the card stays `running` with progress until the last page.
 */

const KIND = 'resume_waiting_email';

function refuseUnlessReady() {
  if (maintenancePaused()) refuse('maintenance_on', 'Maintenance is on. Resume waiting email after it ends.');
  if (!emailInboundEnabled()) refuse('inbound_off', 'Inbound email is turned off. Turn it on before resuming waiting email.');
}

const resumedRows = (resumed: number): CardRow[] => [{ label: 'resumedEmails', value: { type: 'count', count: resumed } }];
// The waiting count moves as mail arrives, so Confirm re-checks only the switches.
const READY = { inboundOn: true, maintenanceOn: false };

export const resumeWaitingEmail = defineStaffTask({
  kind: KIND,
  op: 'run',
  capability: 'chats',
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  offeredToAi: true,
  description: 'Restart inbound emails that are waiting because inbound email was off or maintenance was on. Use after either has ended.',
  notFor: 'Only restarts emails guests already sent that are waiting; it never sends or drafts an email to anyone.',
  args: v.object({}),
  toolParameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  readTools: [],
  irreversible: 'Only restarts waiting emails',
  async preview(ctx) {
    refuseUnlessReady();
    const waiting = await countWaitingEmail(ctx);
    return {
      rows: [
        { label: 'waitingEmails', value: { type: 'count', count: waiting.count, ...(waiting.more ? { atLeast: true } : {}) } },
        { label: 'inboundEmail', value: { type: 'state', on: true } },
        { label: 'maintenance', value: { type: 'state', on: false } },
      ],
      expect: READY,
    };
  },
  // Confirm reads the two switches only, not up to 501 waiting rows again.
  async recheck() {
    refuseUnlessReady();
    return READY;
  },
  async run(ctx, _actor, _args, _expect, { changeId }) {
    const until = Date.now();
    const batch = await resumeWaitingEmailBatch(ctx, { until, cursor: null });
    if (batch.isDone) return { result: { rows: resumedRows(batch.resumed) } };
    await ctx.scheduler.runAfter(batch.nextPageAfterMs, internal.concierge.staffTasks.tasks.resumeWaitingEmail.continueResume, { changeId, step: 1 });
    return {
      result: { rows: resumedRows(batch.resumed) },
      continuing: { state: { until, cursor: batch.continueCursor, resumed: batch.resumed } },
    };
  },
});

/** One more page of the same resume (same `until`, next cursor). A stale or repeated step does nothing. */
export const continueResume = internalMutation({
  args: { changeId: v.id('staffTaskChanges'), step: v.number() },
  returns: v.null(),
  handler: async (ctx, { changeId, step }) => {
    const change = await runningStep(ctx, changeId, step, KIND);
    if (!change?.progress) return null;
    if (maintenancePaused()) { await failRunning(ctx, change, 'maintenance_on'); return null; }
    if (!emailInboundEnabled()) { await failRunning(ctx, change, 'inbound_off'); return null; }
    const { until, cursor, resumed } = change.progress.state;
    if (typeof until !== 'number' || typeof cursor !== 'string' || typeof resumed !== 'number') {
      await failRunning(ctx, change, 'progress_lost');
      return null;
    }
    const batch = await resumeWaitingEmailBatch(ctx, { until, cursor });
    const total = resumed + batch.resumed;
    if (batch.isDone) {
      await finishRunning(ctx, change, { result: { rows: resumedRows(total) } });
      return null;
    }
    const next = await recordProgress(ctx, change, { rows: resumedRows(total), state: { until, cursor: batch.continueCursor, resumed: total } });
    await ctx.scheduler.runAfter(batch.nextPageAfterMs, internal.concierge.staffTasks.tasks.resumeWaitingEmail.continueResume, { changeId, step: next });
    return null;
  },
});
