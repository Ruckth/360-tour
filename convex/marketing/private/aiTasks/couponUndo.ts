import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, StaffActor } from '../../../auth/model';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import {
  choice, count, date, readOnlyCtx, refuseChangedSince, type RunMeta, type StaffTaskUndo, storedId, type TaskExpect, type TaskPreview, type TaskReadCtx, text,
} from '../../../concierge/aiTaskContract';
import { getOrThrow as getMarketingRecord } from '../../catalogModel';
import { changeCouponEndFor, planCouponEnd } from '../../commands/changeCouponEnd';
import { setCouponStatusFor } from '../../commands/setCouponStatus';
import { askAiOrigin, closedRedo, marketingActorFor } from './marketingParts';

/*
 * Undo for the coupon tasks (createCoupon, changeCoupon), through the screens' own setCouponStatus and changeCouponEnd
 * writes. A payload is one coupon target ("fields"), read as one of three steps:
 *   - take down (createdIds names the coupon): a new coupon is archived while nobody has used it, else paused;
 *   - status (before.status): its status goes back; revisionAfter is the coupon's updatedAt after the change;
 *   - last booking day (before.bookTo, null for none): restored with expectedVersion = revisionAfter, the version the
 *     change made, so an Undo never overwrites an edit made since.
 * Each step returns the payload that reverses it (redo). An archived coupon can't change again, so an Undo that archived
 * returns its redo payload closed from the start (closedRedo): the card offers no Redo.
 */

type Status = Doc<'coupons'>['status'];
type Step =
  | { kind: 'takeDown'; couponId: Id<'coupons'>; updatedAt: number }
  | { kind: 'status'; couponId: Id<'coupons'>; updatedAt: number; status: Status }
  | { kind: 'bookTo'; couponId: Id<'coupons'>; version: number; bookTo: string | undefined };

const STATUSES: readonly Status[] = ['draft', 'active', 'paused', 'archived'];

function readStep(ctx: Pick<TaskReadCtx, 'db'>, undo: StaffTaskUndo): Step {
  if (undo.type !== 'fields') refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
  const [target] = undo.targets;
  if (undo.targets.length !== 1 || target.table !== 'coupons') refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
  const couponId = storedId(ctx, 'coupons', target.id);
  if (undo.createdIds?.includes(target.id)) return { kind: 'takeDown', couponId, updatedAt: target.revisionAfter };
  const { status, bookTo } = target.before;
  if (typeof status === 'string' && (STATUSES as readonly string[]).includes(status)) return { kind: 'status', couponId, updatedAt: target.revisionAfter, status: status as Status };
  if ('bookTo' in target.before && (bookTo === null || typeof bookTo === 'string')) return { kind: 'bookTo', couponId, version: target.revisionAfter, bookTo: bookTo ?? undefined };
  refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
}

/** The payloads a coupon change leaves: its status before, or its last booking day before (null for none). */
export const statusUndo = (coupon: Doc<'coupons'>, before: Status): StaffTaskUndo =>
  ({ type: 'fields', targets: [{ table: 'coupons', id: coupon._id, revisionAfter: coupon.updatedAt, before: { status: before } }] });
export const bookToUndo = (couponId: Id<'coupons'>, version: number, before: string | undefined): StaffTaskUndo =>
  ({ type: 'fields', targets: [{ table: 'coupons', id: couponId, revisionAfter: version, before: { bookTo: before ?? null } }] });
export const takeDownUndo = (coupon: Doc<'coupons'>): StaffTaskUndo =>
  ({ type: 'fields', targets: [{ table: 'coupons', id: coupon._id, revisionAfter: coupon.updatedAt, before: {} }], createdIds: [coupon._id] });

/** Nobody has a booking with it, paid or held. */
const unused = (coupon: Doc<'coupons'>) => coupon.used === 0 && (coupon.held ?? 0) === 0;

export const lastDay = (bookTo: string | undefined) => (bookTo ? date(bookTo) : choice('noEnd'));

type Reviewed =
  | { kind: 'status'; step: Extract<Step, { kind: 'takeDown' | 'status' }>; coupon: Doc<'coupons'>; to: Status }
  | { kind: 'bookTo'; step: Extract<Step, { kind: 'bookTo' }>; coupon: Doc<'coupons'>; from: string | undefined };

/** The coupon as it is now, refusing when it moved since the change (or can no longer move back). */
async function review(ctx: TaskReadCtx, actor: StaffActor, undo: StaffTaskUndo): Promise<Reviewed> {
  const step = readStep(ctx, undo);
  const coupon = await ctx.db.get(step.couponId);
  if (!coupon || coupon.system) refuseChangedSince();
  if (step.kind === 'bookTo') {
    const admin = await marketingActorFor(ctx, actor, 'draft');
    if (coupon.currentVersion !== step.version) refuseChangedSince();
    const plan = await planCouponEnd(ctx, admin, { couponId: coupon._id, change: { kind: 'restore', ...(step.bookTo ? { bookTo: step.bookTo } : {}) }, expectedVersion: step.version });
    return { kind: 'bookTo', step, coupon, from: plan.previousBookTo };
  }
  await marketingActorFor(ctx, actor, 'publish');
  if (coupon.updatedAt !== step.updatedAt) refuseChangedSince();
  if (coupon.status === 'archived') refuse('coupon_archived', 'Archived coupons can’t change. Create a new coupon instead.');
  // A new coupon nobody has used goes away (archived); one guests already used stays on record, paused.
  const to: Status = step.kind === 'status' ? step.status : unused(coupon) ? 'archived' : 'paused';
  return { kind: 'status', step, coupon, to };
}

function rows(reviewed: Reviewed): CardRow[] {
  const { coupon } = reviewed;
  if (reviewed.kind === 'bookTo') {
    return [{ label: 'couponCode', value: text(coupon.code) }, { label: 'couponEnds', before: lastDay(reviewed.from), value: lastDay(reviewed.step.bookTo) }];
  }
  return [
    { label: 'couponCode', value: text(coupon.code) },
    { label: 'couponStatus', before: choice(coupon.status), value: choice(reviewed.to) },
    // Says why a new coupon is paused rather than archived.
    ...(reviewed.step.kind === 'takeDown' && !unused(coupon) ? [{ label: 'couponUsed', value: count(coupon.used + (coupon.held ?? 0)) }] : []),
  ];
}

const expectOf = (reviewed: Reviewed): TaskExpect => reviewed.kind === 'bookTo'
  ? { version: reviewed.coupon.currentVersion, bookTo: reviewed.step.bookTo ?? null }
  : { updatedAt: reviewed.coupon.updatedAt, status: reviewed.coupon.status, to: reviewed.to };

/** The reverse both coupon tasks declare. */
export const couponReverse = {
  async preview(ctx: TaskReadCtx, actor: StaffActor, undo: StaffTaskUndo): Promise<TaskPreview> {
    const reviewed = await review(ctx, actor, undo);
    // Archiving can't be redone (`to` is in `expect`, so Confirm sees a change in that).
    return { rows: rows(reviewed), expect: expectOf(reviewed), irreversible: reviewed.kind === 'status' && reviewed.to === 'archived' };
  },
  async run(ctx: MutationCtx, actor: StaffActor, undo: StaffTaskUndo, _expect: TaskExpect, { changeId }: RunMeta) {
    const reviewed = await review(readOnlyCtx(ctx), actor, undo);
    const { coupon } = reviewed;
    const origin = askAiOrigin(changeId);
    if (reviewed.kind === 'bookTo') {
      const admin = await marketingActorFor(ctx, actor, 'draft');
      const change = { kind: 'restore' as const, ...(reviewed.step.bookTo ? { bookTo: reviewed.step.bookTo } : {}) };
      const done = await changeCouponEndFor(ctx, admin, { couponId: coupon._id, change, expectedVersion: reviewed.step.version }, origin);
      return {
        result: { rows: [{ label: 'couponCode', value: text(coupon.code) }, { label: 'couponEnds', value: lastDay(done.bookTo) }] },
        undo: bookToUndo(coupon._id, done.version, done.previousBookTo),
      };
    }
    const admin = await marketingActorFor(ctx, actor, 'publish');
    await setCouponStatusFor(ctx, admin, { couponId: coupon._id, status: reviewed.to, expectedStatus: coupon.status }, origin);
    const after = await getMarketingRecord(ctx, 'coupons', coupon._id);
    const redo = statusUndo(after, coupon.status);
    return {
      result: { rows: [{ label: 'couponCode', value: text(coupon.code) }, { label: 'couponStatus', value: choice(reviewed.to) }] },
      undo: reviewed.to === 'archived' ? closedRedo(redo) : redo,
    };
  },
};
