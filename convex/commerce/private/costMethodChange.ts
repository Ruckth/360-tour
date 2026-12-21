import { internal } from '../../_generated/api';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { costChangeStarts, methodAt, type CostMethod } from '../../shared/commerce/stockCost';
import type { RecordOrigin } from '../../shared/staffTasks';
import { resortLocalParts, resortMidnight } from '../../shared/time';
import type { CommerceSettings } from '../validators';
import { readCommerceSettings } from './readSettings';
import { editCommerceSettings, type AuditValues } from './settings';
import { stockError, stockText } from './stockLedger';

/**
 * Changing the company's stock cost method after the Revenue Department approved it (Revenue Code §65 bis (6)), and
 * cancelling that change before it starts. The operator command (stockValuation.changeMethod) and the Ask AI task
 * (concierge/staffTasks/tasks/changeCostMethod.ts) both write through here, as the real person who did it.
 */

type Costing = NonNullable<CommerceSettings['stockCosting']>;
type CostChange = NonNullable<Costing['changes']>[number];

export const APPROVAL_REF_MAX = 100;
export const COST_CHANGE_REASON_MAX = 500;

/** How the settings audit keeps the cost setting: the latest approved change, so History can word it, not the list. */
export const stockCostingAudit: AuditValues = {
  stockCosting: costing => {
    const latest = costing.changes?.[costing.changes.length - 1];
    return {
      method: costing.method, startedAt: costing.startedAt ?? null, startedBy: costing.startedBy ?? null, changes: costing.changes?.length ?? 0,
      changeTo: latest?.to ?? null, changeEffectiveAt: latest?.effectiveAt ?? null,
    };
  },
};

/** Why a change can't be recorded now. `past`, `not_month_start` and `too_far` are one refusal for the operator command. */
export type CostChangeProblem = 'not_started' | 'past' | 'not_month_start' | 'too_far' | 'pending' | 'same_method';

/** The company's cost setting, for a read-only check (an Ask AI preview): one settings document. */
export async function readStockCosting(ctx: Pick<QueryCtx, 'db'>): Promise<Costing | undefined> {
  return (await ctx.db.query('commerceSettings').withIndex('by_key', q => q.eq('key', 'default')).unique())?.stockCosting;
}

/** A change that has not started yet (at most one exists: a second is refused while one waits). */
export function pendingCostChange(costing: Costing | undefined, now: number): CostChange | undefined {
  return costing?.changes?.find(change => change.effectiveAt > now);
}

/**
 * Whether the company can move to `to` from `effectiveAt`: valuation has started, the date is resort midnight on the
 * 1st of one of the next 12 months (costChangeStarts), no other change is waiting, and the method in effect then is a
 * different one. Pure.
 */
export function costChangeProblem(costing: Costing | undefined, args: { to: CostMethod; effectiveAt: number }, now: number): CostChangeProblem | null {
  if (costing?.startedAt === undefined) return 'not_started';
  if (!Number.isSafeInteger(args.effectiveAt) || args.effectiveAt <= now) return 'past';
  const day = resortLocalParts(args.effectiveAt).date;
  if (!day.endsWith('-01') || resortMidnight(day) !== args.effectiveAt) return 'not_month_start';
  if (!costChangeStarts(resortLocalParts(now).date).includes(day)) return 'too_far';
  if (pendingCostChange(costing, now)) return 'pending';
  if (methodAt(costing, args.effectiveAt) === args.to) return 'same_method';
  return null;
}

const PROBLEM_REFUSALS: Record<CostChangeProblem, [string, string]> = {
  not_started: ['STOCK_VALUATION_NOT_STARTED', 'Valuation has not started.'],
  past: ['INVALID_EFFECTIVE_DATE', 'A method change takes effect at the start of a future month.'],
  not_month_start: ['INVALID_EFFECTIVE_DATE', 'A method change takes effect at the start of a future month.'],
  too_far: ['INVALID_EFFECTIVE_DATE', 'A method change takes effect at the start of one of the next 12 months.'],
  pending: ['STOCK_COSTING_CHANGE_PENDING', 'A method change is already waiting to take effect.'],
  same_method: ['SETTINGS_UNCHANGED', 'The company already uses this method.'],
};

/**
 * The merge is scheduled inside the edit (changeCostMethod), so the edit must apply directly and never become a
 * manager approval request, which would leave the job behind with no change. adjust() sends a settings edit by an owner
 * straight to applyChange (adjustmentPermission: settings edits are owner-only and always 'direct'), and
 * editCommerceSettings throws on any other result, rolling the whole mutation back, job included. This makes the first
 * half explicit here, so a later loosening of who may edit settings fails loudly instead of leaving stray jobs.
 */
function requireDirectEdit(actor: StaffActor) {
  if (actor.role !== 'owner') stockError('STOCK_FORBIDDEN', 'Only a company owner can change the cost method.');
}

export type CostChangeArgs = { to: CostMethod; effectiveAt: number; approvalRef: string; reason: string };
type WriteOptions = { clientKey: string; origin?: RecordOrigin };

/**
 * Records an approved method change through the settings audit (input `stockCostMethodChange`) and schedules the merge
 * for its effective date, keeping the job's id on the change so a cancel can stop it. The caller chooses the request
 * key: the operator command keeps `stock-costing-change:<approvalRef>`, Ask AI uses `ask-ai:<changeId>` so an undo then
 * redo with the same reference is a new edit, not a replay. A replayed key returns the earlier receipt and schedules nothing.
 */
export async function changeCostMethod(ctx: MutationCtx, actor: StaffActor, args: CostChangeArgs, { clientKey, origin }: WriteOptions) {
  requireDirectEdit(actor);
  const settings = await readCommerceSettings(ctx);
  const costing = settings.stockCosting;
  const now = Date.now();
  const problem = costChangeProblem(costing, args, now);
  if (problem) stockError(...PROBLEM_REFUSALS[problem]);
  const from = methodAt(costing!, args.effectiveAt);
  const approvalRef = stockText(args.approvalRef, 'Approval reference', APPROVAL_REF_MAX, true)!;
  const reason = stockText(args.reason, 'Reason', COST_CHANGE_REASON_MAX, true)!;
  let recorded: CostChange | undefined;
  const receipt = await editCommerceSettings(ctx, actor, {
    kind: 'updateSettings', expectedRevision: settings.revision, clientKey, reason,
    input: { operation: 'stockCostMethodChange', from, to: args.to, effectiveAt: args.effectiveAt, approvalRef },
    ...(origin ? { origin } : {}),
  }, async current => {
    // Scheduled here, inside the edit's own transaction, so its id can be saved on the change; a refusal after this
    // point rolls the job back with everything else, and a replay never reaches it.
    const mergeJobId = await ctx.scheduler.runAt(args.effectiveAt, internal.commerce.stockValuation.mergeMethod, { cursor: null });
    recorded = { from, to: args.to, effectiveAt: args.effectiveAt, approvalRef, reason, by: actor.email, at: now, mergeJobId, ...(origin ? { origin } : {}) };
    return { stockCosting: { ...costing!, ...current.stockCosting, changes: [...current.stockCosting?.changes ?? [], recorded] } };
  }, undefined, stockCostingAudit);
  return { ...receipt, change: recorded ?? null };
}

const STARTED: [string, string] = ['STOCK_COSTING_CHANGE_STARTED', 'This method change has already started. It can no longer be cancelled.'];

/** What identifies the change to cancel: the one waiting with this method, date and approval reference. */
export type CostChangeRef = { to: CostMethod; effectiveAt: number; approvalRef: string };

/** Why a change can't be cancelled now: it has started, or the waiting change is not this one (or there is none). */
export type CostCancelProblem = 'started' | 'not_pending';

export function costCancelProblem(costing: Costing | undefined, ref: CostChangeRef, now: number): CostCancelProblem | null {
  if (ref.effectiveAt <= now) return 'started';
  const pending = pendingCostChange(costing, now);
  return pending && pending.to === ref.to && pending.effectiveAt === ref.effectiveAt && pending.approvalRef === ref.approvalRef ? null : 'not_pending';
}

/**
 * Takes a waiting method change back before it starts: removes it through the settings audit (input
 * `stockCostMethodCancel`) and cancels its scheduled merge. Refused once the change's start has come, or once its merge
 * job has begun. A change recorded before the job id was kept has no job to cancel; its merge then finds the method
 * unchanged and does nothing. The history reason is the fixed `cancelledBeforeStart`; the approval reference is in the input.
 */
export async function cancelCostMethodChange(ctx: MutationCtx, actor: StaffActor, ref: CostChangeRef, { clientKey, origin }: WriteOptions) {
  requireDirectEdit(actor);
  const settings = await readCommerceSettings(ctx);
  const costing = settings.stockCosting;
  const now = Date.now();
  const problem = costCancelProblem(costing, ref, now);
  if (problem === 'started') stockError(...STARTED);
  if (problem) stockError('STOCK_COSTING_CHANGE_NOT_PENDING', 'This method change is no longer waiting to take effect.');
  // The merge job, once it has begun (or finished), is the change starting, whatever the clock said a moment ago.
  // The race at the start needs no lock. This cancel reads the job's system document and writes the settings document;
  // the merge reads that settings document (mergeForMethod), and starting the job changes its system document. So
  // Convex's optimistic concurrency control retries whichever commits second: a cancel retried after the job began reads
  // Date.now() and the job's state again and refuses; a merge retried after the cancel finds the method unchanged.
  const pendingJobId = pendingCostChange(costing, now)?.mergeJobId;
  const job = pendingJobId && await ctx.db.system.get('_scheduled_functions', pendingJobId);
  if (job && job.state.kind !== 'pending' && job.state.kind !== 'canceled') stockError(...STARTED);
  let cancelled: CostChange | undefined;
  const receipt = await editCommerceSettings(ctx, actor, {
    kind: 'updateSettings', expectedRevision: settings.revision, clientKey,
    // A fixed reason History translates; the approval reference stays in the input.
    reasonCode: 'cancelledBeforeStart',
    input: { operation: 'stockCostMethodCancel', to: ref.to, effectiveAt: ref.effectiveAt, approvalRef: ref.approvalRef },
    ...(origin ? { origin } : {}),
  }, async current => {
    const changes = current.stockCosting?.changes ?? [];
    cancelled = changes.find(change => change.effectiveAt === ref.effectiveAt && change.approvalRef === ref.approvalRef && change.to === ref.to);
    return { stockCosting: { ...costing!, ...current.stockCosting, changes: changes.filter(change => change !== cancelled) } };
  }, async () => {
    // Checked above: the job is still waiting (or was cancelled already, or is gone), so only a waiting one is cancelled.
    const waiting = cancelled?.mergeJobId && await ctx.db.system.get('_scheduled_functions', cancelled.mergeJobId);
    if (waiting && waiting.state.kind === 'pending') await ctx.scheduler.cancel(waiting._id);
  }, stockCostingAudit);
  return { ...receipt, cancelled: cancelled ?? null };
}
