import { v } from 'convex/values';
import type { Doc } from '../../../_generated/dataModel';
import type { StaffActor } from '../../../auth/model';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import { choice, defineStaffTask, readOnlyCtx, type TaskExpect, type TaskReadCtx, text } from '../../../concierge/aiTaskContract';
import type { MarketingActor } from '../../accessPolicy';
import { getOrThrow as getMarketingRecord } from '../../catalogModel';
import { changeCouponEndFor, planCouponEnd } from '../../commands/changeCouponEnd';
import { setCouponStatusFor } from '../../commands/setCouponStatus';
import { bookToUndo, couponReverse, lastDay, statusUndo } from './couponUndo';
import { askAiOrigin, COUPON_TOOLS, findCouponsTool, marketingActorFor } from './marketingParts';

/**
 * Ask AI task: pause, resume, extend (7 or 30 days) or end today one coupon: the Coupons list's quick actions, through
 * the same writes (setCouponStatus, changeCouponEnd) and the same refusals, e.g. no Extend once the stay dates ended
 * (`coupon_stay_ended`). Pause and resume need the publish right, extend and end today the draft right (a marketer
 * only on drafts). Undo puts the status, or the last booking day, back (couponUndo.ts).
 */

const KIND = 'change_coupon';

const args = v.object({
  coupon_id: v.id('coupons'),
  action: v.union(v.literal('pause'), v.literal('resume'), v.literal('extend'), v.literal('end_today')),
  extend_days: v.optional(v.union(v.literal(7), v.literal(30))),
});
type Args = typeof args.type;

type Reviewed =
  | { kind: 'status'; coupon: Doc<'coupons'>; admin: MarketingActor; to: 'active' | 'paused' }
  | { kind: 'bookTo'; coupon: Doc<'coupons'>; admin: MarketingActor; change: { kind: 'extend'; days: 7 | 30 } | { kind: 'end_today' }; from?: string; to?: string };

/** The change as it would run now; refuses as the list row's action would. */
async function review(ctx: TaskReadCtx, actor: StaffActor, { coupon_id: couponId, action, extend_days: days }: Args): Promise<Reviewed> {
  const coupon = await getMarketingRecord(ctx, 'coupons', couponId);
  if (action === 'pause' || action === 'resume') {
    const admin = await marketingActorFor(ctx, actor, 'publish');
    if (coupon.status === 'archived') refuse('coupon_archived', 'Archived coupons can’t change. Create a new coupon instead.');
    if (action === 'pause' && coupon.status !== 'active') refuse('coupon_not_live', 'This coupon isn’t live, so there is nothing to pause.');
    if (action === 'resume' && coupon.status !== 'paused') refuse('coupon_not_paused', 'This coupon isn’t paused, so there is nothing to resume.');
    return { kind: 'status', coupon, admin, to: action === 'pause' ? 'paused' : 'active' };
  }
  const admin = await marketingActorFor(ctx, actor, 'draft');
  if (action === 'extend' && days === undefined) refuse('invalid_args', 'Choose 7 or 30 more days.');
  const change = action === 'extend' ? { kind: 'extend' as const, days: days ?? 7 } : { kind: 'end_today' as const };
  const plan = await planCouponEnd(ctx, admin, { couponId: coupon._id, change });
  return { kind: 'bookTo', coupon, admin, change, ...(plan.previousBookTo ? { from: plan.previousBookTo } : {}), ...(plan.bookTo ? { to: plan.bookTo } : {}) };
}

function previewRows(reviewed: Reviewed): CardRow[] {
  const code = { label: 'couponCode', value: text(reviewed.coupon.code) };
  return reviewed.kind === 'status'
    ? [code, { label: 'couponStatus', before: choice(reviewed.coupon.status), value: choice(reviewed.to) }]
    : [code, { label: 'couponEnds', before: lastDay(reviewed.from), value: lastDay(reviewed.to) }];
}

const expectOf = (reviewed: Reviewed): TaskExpect => reviewed.kind === 'status'
  ? { updatedAt: reviewed.coupon.updatedAt, status: reviewed.coupon.status, to: reviewed.to }
  : { version: reviewed.coupon.currentVersion, bookTo: reviewed.to ?? null };

export const changeCoupon = defineStaffTask({
  kind: KIND,
  op: 'update',
  // Ask AI is for owners; the Marketing right (publish or draft, by action) is checked on top, as on the list.
  capability: 'manageTeam',
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: 'Change one coupon: pause it, resume it, extend its last booking day by 7 or 30 days (from today if it already closed), or end it today. Find the coupon with find_coupons first. If more than one coupon matches, ask the owner which.',
  notFor: `Never changes a coupon's discount, code or other rules, and never makes a new coupon (${COUPON_TOOLS.create} does).`,
  args,
  toolParameters: {
    type: 'object',
    properties: {
      coupon_id: { type: 'string', description: 'The coupon (a coupon_id from find_coupons).' },
      action: { type: 'string', enum: ['pause', 'resume', 'extend', 'end_today'], description: 'pause a live coupon, resume a paused one, extend its last booking day, or end it today.' },
      extend_days: { type: 'number', enum: [7, 30], description: 'With extend: 7 or 30 days. Leave it out otherwise.' },
    },
    required: ['coupon_id', 'action'],
    additionalProperties: false,
  },
  readTools: [findCouponsTool],
  async preview(ctx, actor, request) {
    const reviewed = await review(ctx, actor, request);
    return { rows: previewRows(reviewed), expect: expectOf(reviewed) };
  },
  async recheck(ctx, actor, request) {
    return expectOf(await review(ctx, actor, request));
  },
  async run(ctx, actor, request, _expect, { changeId }) {
    const reviewed = await review(readOnlyCtx(ctx), actor, request);
    const { coupon, admin } = reviewed;
    const origin = askAiOrigin(changeId);
    const code = { label: 'couponCode', value: text(coupon.code) };
    if (reviewed.kind === 'status') {
      await setCouponStatusFor(ctx, admin, { couponId: coupon._id, status: reviewed.to, expectedStatus: coupon.status }, origin);
      const after = await getMarketingRecord(ctx, 'coupons', coupon._id);
      return { result: { rows: [code, { label: 'couponStatus', value: choice(reviewed.to) }] }, undo: statusUndo(after, coupon.status) };
    }
    const done = await changeCouponEndFor(ctx, admin, { couponId: coupon._id, change: reviewed.change, expectedVersion: coupon.currentVersion }, origin);
    return { result: { rows: [code, { label: 'couponEnds', value: lastDay(done.bookTo) }] }, undo: bookToUndo(coupon._id, done.version, done.previousBookTo) };
  },
  reverse: couponReverse,
});
