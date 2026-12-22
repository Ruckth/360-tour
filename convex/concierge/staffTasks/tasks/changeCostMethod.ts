import { v } from 'convex/values';
import { cancelCostMethodChange, changeCostMethod, costChangeProblem, findWaiting, pendingCostChange, readStockCosting, type CostChangeProblem } from '../../../commerce/model';
import {
  COST_CHANGE_APPROVAL_REF_MAX, COST_CHANGE_REASON_MAX, methodAt, stockCostMethod, type CostMethod,
} from '../../../shared/commerce/stockCost';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import { resortLocalParts, resortMidnight } from '../../../shared/time';
import { defineStaffTask, writeOptions, type StaffReadTool, type TaskPreview, type TaskReadCtx } from '../task';
import type { StaffTaskUndo } from '../validators';

/**
 * Change the company's stock cost method (FIFO ↔ weighted average) from the 1st of a future month, after the Revenue
 * Department approved it (Revenue Code §65 bis (6)). High impact: the owner types the approval reference again before
 * Confirm. Undo takes the waiting change back (and cancels its scheduled merge) until the change starts; after that it
 * stays. The work is commerce's own helpers, the same ones the operator command stockValuation:changeMethod uses, run
 * as the real owner with origin { via: 'askAi', changeId } on the settings history.
 *
 * Request keys are `ask-ai:<changeId>`, never the operator's revision-based request keys.
 * Each confirmed redo gets a new key even when it reuses the same approval reference.
 */

const KIND = 'change_cost_method';
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

type CostUndo = Extract<StaffTaskUndo, { type: 'costMethodChange' }>;

const REFUSALS: Record<CostChangeProblem, [string, string]> = {
  not_started: ['valuation_not_started', 'Stock valuation has not started, so there is no cost method to change yet.'],
  past: ['cost_start_passed', 'That month has already started. Pick a month that has not started yet.'],
  not_month_start: ['cost_start_not_month_start', 'A new cost method starts on the 1st of a month. Pick the 1st.'],
  too_far: ['cost_start_too_far', 'A new cost method can start at most 12 months ahead. Pick a month within the next 12.'],
  pending: ['cost_change_pending', 'A cost method change is already waiting to start. Undo it first, or wait until it starts.'],
  same_method: ['same_cost_method', 'The company already uses this method from that month.'],
};
const STARTED: [string, string] = ['cost_change_started', 'This cost method change has already started, so it can no longer be undone.'];

/** Resort midnight of a YYYY-MM-DD day, or null when the text is not a real calendar day. */
function dayStart(day: string): number | null {
  if (!ISO_DAY.test(day)) return null;
  const at = resortMidnight(day);
  return Number.isFinite(at) && resortLocalParts(at).date === day ? at : null;
}

function cleanText(value: string, max: number, field: string) {
  const text = value.trim();
  if (!text || text.length > max) refuse('invalid_args', `Enter the ${field} (at most ${max} characters).`);
  return text;
}

/** The method the company moves from, or the task's refusal when the change can't be recorded now. */
async function checkChange(ctx: TaskReadCtx, to: CostMethod, effectiveAt: number) {
  const check = costChangeProblem(await readStockCosting(ctx), { to, effectiveAt }, Date.now());
  if ('problem' in check) refuse(...REFUSALS[check.problem]);
  return check.from;
}

/** The card's rows: the method from → to, start day, approval reference and the reason that will appear in History. */
const changeRows = (from: CostMethod, to: CostMethod, effectiveAt: number, approvalRef: string, reason: string): CardRow[] => [
  { label: 'costMethod', before: { type: 'method', method: from }, value: { type: 'method', method: to } },
  { label: 'startsOn', value: { type: 'date', date: resortLocalParts(effectiveAt).date } },
  { label: 'approvalRef', value: { type: 'text', text: approvalRef } },
  { label: 'reason', value: { type: 'text', text: reason } },
];

/**
 * The undo card's rows, worded as taking the waiting change back rather than as a new change: which change it cancels,
 * the start it would have had, the method that stays, and the approval reference.
 */
const cancelRows = (stays: CostMethod, to: CostMethod, effectiveAt: number, approvalRef: string): CardRow[] => [
  { label: 'cancelsChangeTo', value: { type: 'method', method: to } },
  { label: 'plannedStart', value: { type: 'date', date: resortLocalParts(effectiveAt).date } },
  { label: 'staysOn', value: { type: 'method', method: stays } },
  { label: 'approvalRef', value: { type: 'text', text: approvalRef } },
];

/** What a run did, without repeating the card: the change is now waiting to start, or was taken back. */
const outcomeRows = (waiting: boolean): CardRow[] => [{ label: 'costChange', value: { type: 'state', on: waiting } }];

/** The change a fresh request key recorded. A replay records nothing, which ask-ai:<changeId> (used once) never does. */
function recorded<Change>(result: { change: Change | null }): Change {
  if (!result.change) throw new Error('A new Ask AI request key replayed a cost method change'); // invariant-only: ask-ai:<changeId> is used once
  return result.change;
}

function costUndo(undo: StaffTaskUndo): CostUndo {
  if (undo.type !== 'costMethodChange') refuse('changed_since', 'This undo does not match the change. Check Stock › Valuation by hand.');
  return undo;
}

/** The method in use, since when, and any change waiting to start. The approval reference is left out: only the owner writes it. */
const checkCostMethod: StaffReadTool = {
  name: 'check_cost_method',
  description: "Which stock cost method the company uses now (fifo, or average = weighted average), since which day, and any change waiting to start with its start date. Days are resort time.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  args: v.object({}),
  toolParameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  async read(ctx) {
    const costing = await readStockCosting(ctx);
    if (costing?.startedAt === undefined) return { valuation_started: false };
    const now = Date.now();
    // The newest change that has started; without one the first method still applies, from the day valuation started.
    const since = Math.max(costing.startedAt, ...(costing.changes ?? []).map(change => change.effectiveAt).filter(at => at <= now));
    const waiting = pendingCostChange(costing, now);
    return {
      valuation_started: true, method: methodAt(costing, now), since: resortLocalParts(since).date,
      waiting_change: waiting ? { to: waiting.to, starts_on: resortLocalParts(waiting.effectiveAt).date } : null,
    };
  },
};

export const changeCostMethodTask = defineStaffTask({
  kind: KIND,
  op: 'update',
  capability: 'settings',
  ownerOnly: true,
  impact: 'high',
  typedField: 'approvalRef',
  // The approval reference comes from the owner: the chat may only copy one they wrote, and the card gives no hint of it.
  typedFromOwner: true,
  // Company-wide and, once the month starts, permanent: destructive, and a second identical call is refused, not repeated.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: "Change the company's stock cost method (FIFO or weighted average) from the 1st of a future month, after the Revenue Department approved the change. Needs from the owner: the approval reference (never make one up or guess it; if the owner has not given it, ask for it in a reply and prepare no card), the month it starts and a short reason. It can be undone until that month starts. To only answer which method is in use, use check_cost_method.",
  notFor: "Changing one product's cost or price, or correcting a stock count.",
  args: v.object({ method: stockCostMethod, startDate: v.string(), approvalRef: v.string(), reason: v.string() }),
  toolParameters: {
    type: 'object',
    properties: {
      method: { type: 'string', pattern: '^(fifo|average)$', description: 'The new method: fifo, or average (weighted average).' },
      startDate: { type: 'string', description: 'The 1st of the month the new method starts, as YYYY-MM-DD in resort time. Must be a month that has not started yet.' },
      approvalRef: { type: 'string', description: "The Revenue Department approval reference, exactly as the owner wrote it. Never invent one: ask the owner if it is missing." },
      reason: { type: 'string', description: "A short reason, in the owner's words." },
    },
    required: ['method', 'startDate', 'approvalRef', 'reason'],
    additionalProperties: false,
  },
  readTools: [checkCostMethod],
  async preview(ctx, _actor, args) {
    const effectiveAt = dayStart(args.startDate);
    if (effectiveAt === null) refuse('invalid_args', 'Enter the start as a date, YYYY-MM-DD.');
    const approvalRef = cleanText(args.approvalRef, COST_CHANGE_APPROVAL_REF_MAX, 'approval reference');
    const reason = cleanText(args.reason, COST_CHANGE_REASON_MAX, 'reason');
    const from = await checkChange(ctx, args.method, effectiveAt);
    return { rows: changeRows(from, args.method, effectiveAt, approvalRef, reason), expect: { from, to: args.method, effectiveAt }, undoUntil: effectiveAt };
  },
  async run(ctx, actor, args, _expect, { changeId }) {
    // Confirm re-ran the preview first, so the day is valid and the change can still be recorded.
    const effectiveAt = dayStart(args.startDate)!;
    const change = recorded(await changeCostMethod(ctx, actor, { to: args.method, effectiveAt, approvalRef: args.approvalRef, reason: args.reason },
      writeOptions(changeId)));
    return {
      result: { rows: outcomeRows(true) },
      undo: {
        type: 'costMethodChange', action: 'cancel', from: change.from, to: change.to, effectiveAt,
        approvalRef: change.approvalRef, reason: change.reason, until: effectiveAt,
      },
    };
  },
  reverse: {
    async preview(ctx, _actor, payload): Promise<TaskPreview> {
      const undo = costUndo(payload);
      const { to, effectiveAt, approvalRef } = undo;
      if (undo.action === 'cancel') {
        const found = findWaiting(await readStockCosting(ctx), { to, effectiveAt, approvalRef }, Date.now());
        if ('problem' in found) {
          if (found.problem === 'started') refuse(...STARTED);
          refuse('changed_since', 'The waiting cost method change is no longer this one. Check Stock › Valuation.');
        }
        // Undoing it: from that day the method stays what it is, instead of moving to `to`.
        return { rows: cancelRows(undo.from, to, effectiveAt, approvalRef), expect: { action: 'cancel', to, effectiveAt, approvalRef } };
      }
      if (effectiveAt <= Date.now()) refuse(...STARTED);
      const from = await checkChange(ctx, to, effectiveAt);
      return { rows: changeRows(from, to, effectiveAt, approvalRef, undo.reason), expect: { action: 'reapply', from, to, effectiveAt, approvalRef } };
    },
    async run(ctx, actor, payload, _expect, { changeId }) {
      const undo = costUndo(payload);
      const { to, effectiveAt, approvalRef } = undo;
      if (undo.action === 'cancel') {
        await cancelCostMethodChange(ctx, actor, { to, effectiveAt, approvalRef }, writeOptions(changeId));
        return { result: { rows: outcomeRows(false) }, undo: { ...undo, action: 'reapply' } };
      }
      const change = recorded(await changeCostMethod(ctx, actor, { to, effectiveAt, approvalRef, reason: undo.reason }, writeOptions(changeId)));
      return { result: { rows: outcomeRows(true) }, undo: { ...undo, from: change.from, action: 'cancel' } };
    },
  },
});
