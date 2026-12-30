import { v } from 'convex/values';
import type { Doc } from '../../../_generated/dataModel';
import type { StaffActor } from '../../../auth/model';
import { fallbackSlug, numberedSlug, slugFromName } from '../../../shared/linkSlugs';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import {
  choice, defineStaffTask, readOnlyCtx, refuseChangedSince, type StaffTaskUndo, storedId, type TaskExpect, type TaskReadCtx, text, UNDO_REFUSAL_MESSAGES,
} from '../../../concierge/aiTaskContract';
import { getOrThrow as getMarketingRecord, slugCheck, validateLinkDestination } from '../../catalogModel';
import { saveLinkFor } from '../../commands/saveLink';
import { linkBackToDraft, setLinkStatusFor } from '../../commands/setLinkStatus';
import { UNDO_TO_DRAFT_MS } from '../../undoToDraft';
import { askAiOrigin, campaignRows, closedRedo, findCampaignsTool, findCouponsTool, findLinksTool, findVillasTool, marketingActorFor, openCampaign } from './marketingParts';

/**
 * Ask AI task: make a tracking link for an existing campaign that opens the booking page, a villa page or the spa menu,
 * optionally suggesting a coupon. It is the New link form's own save (saveLink): live in one step ("Create & copy") for a
 * person with the publish right, otherwise a draft, and the card says which and why. Its short link comes from its
 * name, numbered -2, -3 … when taken (shared/linkSlugs, the form's rule; the server's slug check decides).
 * Undo takes a live link back to draft by the Links screen's own rule (setLinkStatus, undoToDraft.wentLive): within
 * 10 minutes, with no change since and before anyone opened it. A draft link is archived instead, and an archived link
 * can't change again, so that Undo has no Redo.
 */

const KIND = 'make_tracking_link';
const MAX_NAME = 120;
/** Numbered slugs tried before the card refuses: base, base-2 … base-20. */
const SLUG_TRIES = 20;

const args = v.object({
  name: v.string(),
  campaign_id: v.id('marketingCampaigns'),
  opens: v.union(v.literal('booking'), v.literal('villa'), v.literal('spa')),
  villa_slug: v.optional(v.string()),
  coupon_id: v.optional(v.id('coupons')),
});
type Args = typeof args.type;

/** The same pseudo-random digits for the same name, so a Thai name gets the same fallback slug at preview and Confirm. */
function seededRandom(name: string): () => number {
  let seed = 2166136261;
  for (const char of name) seed = Math.imul(seed ^ (char.codePointAt(0) ?? 0), 16777619);
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** The first free slug of the name's: base, base-2, base-3 …, each passed by the server's own slug check. */
async function freeSlug(ctx: TaskReadCtx, name: string): Promise<string> {
  const base = slugFromName(name) || fallbackSlug(seededRandom(name));
  for (let n = 1; n <= SLUG_TRIES; n += 1) {
    const checked = await slugCheck(ctx, numberedSlug(base, n));
    if (checked.ok) return checked.slug;
  }
  refuse('slug_taken', 'Every short link made from this name is taken. Use another name.');
}

type Reviewed = {
  name: string; slug: string; campaign: Doc<'marketingCampaigns'>; villa: Doc<'properties'> | null; coupon: Doc<'coupons'> | null;
  destination: Doc<'marketingLinks'>['destination']; publish: boolean; draftWhy: 'noPublishRight' | 'villaHidden' | null;
};

/** The link the card would make; refuses as the New link form's save would. */
async function review(ctx: TaskReadCtx, actor: StaffActor, request: Args): Promise<Reviewed> {
  const admin = await marketingActorFor(ctx, actor, 'draft');
  const name = request.name.trim();
  if (!name || name.length > MAX_NAME) refuse('invalid_args', `Give the link a name staff will recognise, up to ${MAX_NAME} characters.`);
  const campaign = await openCampaign(ctx, request.campaign_id);
  const coupon = request.coupon_id ? await getMarketingRecord(ctx, 'coupons', request.coupon_id) : null;
  let villa: Doc<'properties'> | null = null;
  let destination: Reviewed['destination'] = request.opens === 'booking' ? { kind: 'booking' } : { kind: 'services' };
  if (request.opens === 'villa') {
    const slug = request.villa_slug?.trim();
    if (!slug) refuse('invalid_args', 'Choose the villa the link opens.');
    villa = await ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', slug)).unique();
    if (!villa) refuse('property_not_found', 'Property not found. Choose an available villa.');
    destination = { kind: 'villa', propertySlug: villa.slug };
  }
  // Live in one step needs the publish right and, as on the form, a villa guests can see.
  const draftWhy = !admin.capabilities.publish ? 'noPublishRight' as const : villa && villa.status !== 'active' ? 'villaHidden' as const : null;
  const publish = draftWhy === null;
  await validateLinkDestination(ctx, destination, publish);
  return { name, slug: await freeSlug(ctx, name), campaign, villa, coupon, destination, publish, draftWhy };
}

const OPENS = { booking: 'bookingPage', villa: 'villaPage', spa: 'spaMenu' } as const;

function previewRows(reviewed: Reviewed, opens: Args['opens']): CardRow[] {
  return [
    { label: 'linkName', value: text(reviewed.name) },
    { label: 'shortLink', value: text(`/${reviewed.slug}`) },
    ...campaignRows(reviewed.campaign),
    { label: 'linkOpens', value: choice(OPENS[opens]) },
    ...(reviewed.villa ? [{ label: 'villaPage', value: text(reviewed.villa.name) }] : []),
    { label: 'linkCoupon', value: reviewed.coupon ? text(reviewed.coupon.code) : choice('none') },
    { label: 'linkStatus', value: choice(reviewed.publish ? 'active' : 'draft') },
    ...(reviewed.draftWhy ? [{ label: 'whyDraft', value: choice(reviewed.draftWhy) }] : []),
  ];
}

const expectOf = (reviewed: Reviewed): TaskExpect => ({
  slug: reviewed.slug, publish: reviewed.publish, campaignId: reviewed.campaign._id,
  couponId: reviewed.coupon?._id ?? null, villa: reviewed.villa?.slug ?? null,
});

// ---------- Reverse: back to draft (or archive a draft); a redo puts the status back ----------

type Step = { link: Doc<'marketingLinks'>; to: Doc<'marketingLinks'>['status'] };

async function reviewUndo(ctx: TaskReadCtx, actor: StaffActor, undo: StaffTaskUndo): Promise<Step> {
  await marketingActorFor(ctx, actor, 'publish');
  if (undo.type !== 'fields') refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
  const [target] = undo.targets;
  if (undo.targets.length !== 1 || target.table !== 'marketingLinks') refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
  const link = await ctx.db.get(storedId(ctx, 'marketingLinks', target.id));
  if (!link || link.updatedAt !== target.revisionAfter) refuseChangedSince();
  if (link.status === 'archived') refuse('link_archived', 'Archived links can’t change. Make a new link instead.');
  const created = undo.createdIds?.includes(target.id) === true;
  const before = target.before.status;
  const to = created ? (link.status === 'draft' ? 'archived' : 'draft')
    : before === 'draft' || before === 'active' || before === 'paused' || before === 'archived' ? before : refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
  if (to === 'draft' && link.status !== 'draft' && !await linkBackToDraft(ctx, link, Date.now())) {
    if (link.opens > 0) refuse('link_opened', 'Someone already opened this link, so it stays live. Pause or archive it instead.');
    if (created) refuse('window_closed', UNDO_REFUSAL_MESSAGES.window_closed);
    refuse('link_stays_live', 'A link cannot return to draft once it was published this way. Pause or archive it instead.');
  }
  if (to === 'active') await validateLinkDestination(ctx, link.destination, true);
  return { link, to };
}

const stepRows = ({ link, to }: Step): CardRow[] => [
  { label: 'linkName', value: text(link.name) },
  { label: 'shortLink', value: text(`/${link.slug}`) },
  { label: 'linkStatus', before: choice(link.status), value: choice(to) },
];

export const makeTrackingLink = defineStaffTask({
  kind: KIND,
  op: 'create',
  // Ask AI is for owners; the Marketing right (draft, and publish to go live) is checked on top, as on the form.
  capability: 'manageTeam',
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: 'Make a tracking link (a short link like /songkran-ig) for an existing campaign (find it with find_campaigns), opening the booking page, a villa page (find it with find_villas) or the spa menu, optionally suggesting a coupon (find_coupons). It goes live at once; its short link is made from the name. Ask the owner which campaign if they did not say.',
  notFor: 'Never makes a new campaign, edits an existing link, or posts anything: it only makes the link for the owner to share.',
  args,
  toolParameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'What staff call the link, e.g. "Instagram bio · Songkran".' },
      campaign_id: { type: 'string', description: 'The campaign (a campaign_id from find_campaigns).' },
      opens: { type: 'string', enum: ['booking', 'villa', 'spa'], description: 'Where it takes guests: the booking page, one villa page, or the spa menu.' },
      villa_slug: { type: 'string', description: 'With villa: the villa_slug from find_villas. Leave it out otherwise.' },
      coupon_id: { type: 'string', description: 'A coupon to suggest (a coupon_id from find_coupons). Leave it out for none.' },
    },
    required: ['name', 'campaign_id', 'opens'],
    additionalProperties: false,
  },
  readTools: [findCampaignsTool, findVillasTool, findCouponsTool, findLinksTool],
  async preview(ctx, actor, request) {
    const reviewed = await review(ctx, actor, request);
    return { rows: previewRows(reviewed, request.opens), expect: expectOf(reviewed) };
  },
  async recheck(ctx, actor, request) {
    return expectOf(await review(ctx, actor, request));
  },
  async run(ctx, actor, request, _expect, { changeId }) {
    const reviewed = await review(readOnlyCtx(ctx), actor, request);
    const admin = await marketingActorFor(ctx, actor, 'draft');
    const linkId = await saveLinkFor(ctx, admin, {
      slug: reviewed.slug, name: reviewed.name, campaignId: reviewed.campaign._id, destination: reviewed.destination,
      ...(reviewed.coupon ? { couponId: reviewed.coupon._id } : {}), entry: 'link', ...(reviewed.publish ? { publish: true } : {}),
    }, askAiOrigin(changeId));
    const link = await getMarketingRecord(ctx, 'marketingLinks', linkId);
    return {
      result: { rows: [{ label: 'shortLink', value: text(`/${link.slug}`) }, { label: 'linkStatus', value: choice(link.status) }] },
      // The Links screen's own window: back to draft only within ten minutes of its history entry (never later than it).
      undo: { type: 'fields', targets: [{ table: 'marketingLinks', id: link._id, revisionAfter: link.updatedAt, before: {} }], createdIds: [link._id], until: link.createdAt + UNDO_TO_DRAFT_MS },
    };
  },
  reverse: {
    async preview(ctx, actor, undo) {
      const step = await reviewUndo(ctx, actor, undo);
      // Archiving can't be redone.
      return { rows: stepRows(step), expect: { updatedAt: step.link.updatedAt, status: step.link.status, to: step.to }, irreversible: step.to === 'archived' };
    },
    async run(ctx, actor, undo, _expect, { changeId }) {
      const step = await reviewUndo(readOnlyCtx(ctx), actor, undo);
      const admin = await marketingActorFor(ctx, actor, 'publish');
      await setLinkStatusFor(ctx, admin, { linkId: step.link._id, status: step.to, expectedStatus: step.link.status }, askAiOrigin(changeId));
      const after = await getMarketingRecord(ctx, 'marketingLinks', step.link._id);
      const redo: StaffTaskUndo = { type: 'fields', targets: [{ table: 'marketingLinks', id: after._id, revisionAfter: after.updatedAt, before: { status: step.link.status } }] };
      return {
        result: { rows: [{ label: 'shortLink', value: text(`/${after.slug}`) }, { label: 'linkStatus', value: choice(after.status) }] },
        undo: after.status === 'archived' ? closedRedo(redo) : redo,
      };
    },
  },
});
