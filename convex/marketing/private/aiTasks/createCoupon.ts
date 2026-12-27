import { v } from 'convex/values';
import type { Doc } from '../../../_generated/dataModel';
import type { StaffActor } from '../../../auth/model';
import { percentMeansBaht } from '../../../shared/couponDiscount';
import { isIsoDate } from '../../../shared/dates';
import { bahtToSatang, percentToBasisPoints } from '../../../shared/money';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import { resortTodayIso } from '../../../shared/time';
import { choice, defineStaffTask, readOnlyCtx, type TaskReadCtx, text } from '../../../concierge/aiTaskContract';
import { getOrThrow as getMarketingRecord, normalizeRuleTargets, validatedCouponCode, validateRules } from '../../catalogModel';
import { requireFreeCouponCode, saveCouponFor } from '../../commands/saveCoupon';
import { setCouponStatusFor } from '../../commands/setCouponStatus';
import { couponReverse, lastDay, takeDownUndo } from './couponUndo';
import { askAiOrigin, campaignRows, COUPON_TOOLS, discountValue, findCampaignsTool, marketingActorFor, openCampaign } from './marketingParts';

/**
 * Ask AI task: create a coupon with a code, a % or ฿ discount, what it applies to, an optional last booking day and an
 * optional campaign. It is the coupon builder's own save (saveCoupon), then its publish (setCouponStatus → live) for a
 * person with the publish right, as "Save & publish" does; without it the coupon is saved as a draft and the card says
 * so. Undo archives it while nobody has used it (its code stays taken), else pauses it (couponUndo.ts), and the undo
 * card says which.
 */

const KIND = 'create_coupon';
type Rules = Pick<Doc<'couponVersions'>, 'benefit' | 'scope' | 'bookTo'>;

/** Keeps the satang conversion in range; a bigger coupon is refused here, not by the money math. */
const MAX_DISCOUNT_BAHT = 10_000_000;

const SCOPES = { stays: 'accommodation', spa: 'services', both: 'accommodation_and_services' } as const;

const args = v.object({
  code: v.string(),
  discount: v.number(),
  unit: v.union(v.literal('percent'), v.literal('baht')),
  applies_to: v.union(v.literal('stays'), v.literal('spa'), v.literal('both')),
  last_booking_day: v.optional(v.string()),
  campaign_id: v.optional(v.id('marketingCampaigns')),
});
type Args = typeof args.type;

type Reviewed = { code: string; rules: Rules; campaign: Doc<'marketingCampaigns'> | null; publish: boolean };

/** The coupon the card would make, checked by the builder's own rules; refuses as saveCoupon would. */
async function review(ctx: TaskReadCtx, actor: StaffActor, request: Args): Promise<Reviewed> {
  const admin = await marketingActorFor(ctx, actor, 'draft');
  const code = validatedCouponCode(request.code);
  if (!Number.isFinite(request.discount) || request.discount <= 0 || request.discount > MAX_DISCOUNT_BAHT) refuse('invalid_coupon_benefit', 'Enter a discount: a percentage from 1 to 100, or a baht amount.');
  // Over 100 "percent" is baht, as the coupon builder reads it.
  const percent = request.unit === 'percent' && !percentMeansBaht(request.discount);
  const benefit: Rules['benefit'] = percent
    ? { kind: 'percent', percent: percentToBasisPoints(request.discount) }
    : { kind: 'fixed', amount: bahtToSatang(request.discount) };
  const bookTo = request.last_booking_day;
  if (bookTo !== undefined && (!isIsoDate(bookTo) || bookTo < resortTodayIso(Date.now()))) {
    refuse('coupon_end_past', 'Choose a last booking day from today on.');
  }
  const rules = normalizeRuleTargets({ benefit, scope: SCOPES[request.applies_to], ...(bookTo ? { bookTo } : {}) });
  validateRules(rules);
  await requireFreeCouponCode(ctx, code);
  const campaign = request.campaign_id ? await openCampaign(ctx, request.campaign_id) : null;
  return { code, rules, campaign, publish: admin.capabilities.publish };
}

function previewRows({ code, rules, campaign, publish }: Reviewed, appliesTo: Args['applies_to']): CardRow[] {
  return [
    { label: 'couponCode', value: text(code) },
    { label: 'discount', value: discountValue(rules.benefit) },
    { label: 'appliesTo', value: choice(appliesTo) },
    { label: 'couponEnds', value: lastDay(rules.bookTo) },
    ...campaignRows(campaign),
    { label: 'couponStatus', value: choice(publish ? 'active' : 'draft') },
  ];
}

const expectOf = ({ code, publish }: Reviewed) => ({ code, publish });

export const createCoupon = defineStaffTask({
  kind: KIND,
  op: 'create',
  // Ask AI is for owners; the Marketing right (draft, and publish to go live) is checked on top, as on the screen.
  capability: 'manageTeam',
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: 'Create a coupon code guests type at booking: a percent or baht discount on stays, spa or both, with an optional last booking day and campaign (find it with find_campaigns). It goes live at once. A percent over 100 is read as baht.',
  notFor: `Only makes a new coupon; to pause, resume, extend or end an existing one use ${COUPON_TOOLS.change}.`,
  args,
  toolParameters: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'The code guests type: 3 to 32 letters, digits or hyphens, e.g. SONGKRAN15.' },
      discount: { type: 'number', description: 'The discount: a percentage (1 to 100) or a baht amount, by unit.' },
      unit: { type: 'string', enum: ['percent', 'baht'], description: 'percent for "15%", baht for "฿500".' },
      applies_to: { type: 'string', enum: ['stays', 'spa', 'both'], description: 'What it takes money off: villa stays, spa treatments, or both. Stays unless the owner says otherwise.' },
      last_booking_day: { type: 'string', description: 'The last day guests can book with it (YYYY-MM-DD, resort time). Leave it out for no end.' },
      campaign_id: { type: 'string', description: 'The campaign it belongs to (a campaign_id from find_campaigns). Leave it out for none.' },
    },
    required: ['code', 'discount', 'unit', 'applies_to'],
    additionalProperties: false,
  },
  readTools: [findCampaignsTool],
  async preview(ctx, actor, request) {
    const reviewed = await review(ctx, actor, request);
    return { rows: previewRows(reviewed, request.applies_to), expect: expectOf(reviewed) };
  },
  async recheck(ctx, actor, request) {
    return expectOf(await review(ctx, actor, request));
  },
  async run(ctx, actor, request, _expect, { changeId }) {
    const { code, rules, campaign, publish } = await review(readOnlyCtx(ctx), actor, request);
    const admin = await marketingActorFor(ctx, actor, 'draft');
    const origin = askAiOrigin(changeId);
    const { couponId } = await saveCouponFor(ctx, admin, { code, ...(campaign ? { campaignId: campaign._id } : {}), ...rules }, origin);
    if (publish) await setCouponStatusFor(ctx, admin, { couponId, status: 'active' }, origin);
    const coupon = await getMarketingRecord(ctx, 'coupons', couponId);
    return {
      result: { rows: [{ label: 'couponCode', value: text(code) }, { label: 'couponStatus', value: choice(coupon.status) }] },
      undo: takeDownUndo(coupon),
    };
  },
  reverse: couponReverse,
});
