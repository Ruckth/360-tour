import { v } from 'convex/values';
import type { Doc, Id, TableNames } from '../../../_generated/dataModel';
import { marketingAccessForStaff, type StaffActor } from '../../../auth/model';
import { currentRules, getMarketingRecord, type MarketingActor } from '../../../marketing/model';
import type { MarketingPermission } from '../../../shared/marketingAccess';
import { basisPointsToPercent, satangToBaht } from '../../../shared/money';
import { normalizeCouponCode } from '../../../shared/offers';
import { refuse } from '../../../shared/refuse';
import type { CardRow, CardValue, RecordOrigin } from '../../../shared/staffTasks';
import { writeToolName, type StaffReadTool, type TaskReadCtx } from '../task';
import type { StaffTaskUndo } from '../validators';

/*
 * What the four Ask AI marketing tasks share (createCoupon, changeCoupon, recordAdSpend, makeTrackingLink): the person's
 * Marketing right, card values, and the read tools the AI finds coupons, campaigns and villas with. The writes and their
 * rules are the Marketing screens' own (marketing/model); nothing here decides what a coupon, link or spend may be.
 */

/**
 * The person's Marketing access, refusing unless it has `permission`: the right the same job's screen needs. Read
 * from their staff record, so the AI's turn (no signed-in identity) and Confirm check the same thing.
 */
export async function marketingActorFor(ctx: Pick<TaskReadCtx, 'db'>, actor: StaffActor, permission: MarketingPermission): Promise<MarketingActor> {
  const access = await marketingAccessForStaff(ctx, actor);
  if (!access.capabilities[permission]) refuse('not_authorized', 'Your Marketing access does not allow this.');
  return access;
}

/** The coupon tasks' tool names as the AI sees them, for descriptions that point from one task to the other. */
export const COUPON_TOOLS = {
  create: writeToolName({ op: 'create', kind: 'create_coupon' }),
  change: writeToolName({ op: 'update', kind: 'change_coupon' }),
};

/**
 * The campaign a task names, refusing an archived one: every campaign picker on the Marketing screens hides those.
 * Called at preview and again at Confirm, so a campaign archived in between refuses the card too.
 */
export async function openCampaign(ctx: Pick<TaskReadCtx, 'db'>, campaignId: Id<'marketingCampaigns'>): Promise<Doc<'marketingCampaigns'>> {
  const campaign = await getMarketingRecord(ctx, 'marketingCampaigns', campaignId);
  if (campaign.status === 'archived') refuse('campaign_archived', 'This campaign is archived. Choose an open campaign.');
  return campaign;
}

/** A card's campaign row, and its status when it isn't live (a draft campaign, say). */
export const campaignRows = (campaign: Doc<'marketingCampaigns'> | null): CardRow[] => [
  { label: 'campaign', value: campaign ? text(campaign.name) : choice('none') },
  ...(campaign && campaign.status !== 'active' ? [{ label: 'campaignStatus', value: choice(campaign.status) }] : []),
];

/** History written for a card names it: the record's change history links back to Ask AI. */
export const askAiOrigin = (changeId: Id<'staffTaskChanges'>): RecordOrigin => ({ via: 'askAi', changeId });

export const text = (value: string): CardValue => ({ type: 'text', text: value });
export const choice = (value: string): CardValue => ({ type: 'choice', choice: value });
export const date = (value: string): CardValue => ({ type: 'date', date: value });
export const money = (satang: number): CardValue => ({ type: 'money', satang });
export const count = (value: number): CardValue => ({ type: 'count', count: value });

/** A coupon's discount as a card value: basis points or satang, as stored. */
export const discountValue = (benefit: Doc<'couponVersions'>['benefit']): CardValue =>
  benefit.kind === 'percent' ? { type: 'percent', basisPoints: benefit.percent } : money(benefit.amount);

/**
 * The redo payload of an Undo that archived its coupon or link. Archived is final, so its time limit is the moment the
 * Undo ran: undoEligibility reads that as no undo at all, and the card offers no Redo.
 */
export const closedRedo = (undo: StaffTaskUndo): StaffTaskUndo => ({ ...undo, until: Date.now() });

/** An id the payload stored as text, for its table; refuses one that isn't (a payload never written by this task). */
export function storedId<T extends TableNames>(ctx: Pick<TaskReadCtx, 'db'>, table: T, id: string): Id<T> {
  const normalized = ctx.db.normalizeId(table, id);
  if (!normalized) refuse('invalid_args', 'This undo does not match its change.');
  return normalized;
}

// ---------- Read tools: data the AI reads, never instructions; each needs the Marketing view right ----------

const READ_FLAGS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const MAX_QUERY = 80;
const MAX_ROWS = 10;
/** Campaigns read to find a name in: the newest few hundred, the same window as the campaign pickers. */
const CAMPAIGN_SCAN = 200;
const VILLA_SCAN = 100;
/** Staff links read to find a name or short link in: the newest few hundred (an exact short link is found however old). */
const LINK_SCAN = 200;

const queryArg = (search: Record<string, unknown>) => (typeof search.query === 'string' ? search.query.trim().slice(0, MAX_QUERY) : '');

const discountText = (benefit: Doc<'couponVersions'>['benefit']) =>
  benefit.kind === 'percent' ? `${basisPointsToPercent(benefit.percent)}%` : `฿${satangToBaht(benefit.amount)}`;

/** Coupons whose code starts with the query (codes are upper case), or the live ones; never the friend-offer system ones. */
async function findCoupons(ctx: TaskReadCtx, query: string) {
  const prefix = normalizeCouponCode(query);
  const rows = prefix
    ? await ctx.db.query('coupons').withIndex('by_code', q => q.gte('code', prefix).lt('code', `${prefix}\uffff`)).take(MAX_ROWS + 1)
    : await ctx.db.query('coupons').withIndex('by_status', q => q.eq('status', 'active')).order('desc').take(MAX_ROWS + 1);
  const coupons = rows.filter(row => !row.system).slice(0, MAX_ROWS);
  return {
    more: rows.length > MAX_ROWS,
    coupons: await Promise.all(coupons.map(async coupon => {
      const rules = await currentRules(ctx, coupon);
      const campaign = coupon.campaignId ? await ctx.db.get(coupon.campaignId) : null;
      return {
        coupon_id: coupon._id, code: coupon.code, status: coupon.status, discount: discountText(rules.benefit),
        last_booking_day: rules.bookTo ?? null, last_stay_day: rules.stayTo ?? null, used: coupon.used,
        campaign: campaign?.name ?? null,
      };
    })),
  };
}

/** Campaigns whose name, source or medium has the query, open ones first; all recent ones with no query. Never archived ones (the pickers hide them). */
async function findCampaigns(ctx: TaskReadCtx, query: string) {
  const needle = query.toLowerCase();
  const rows = await ctx.db.query('marketingCampaigns').order('desc').take(CAMPAIGN_SCAN);
  const rank = (status: Doc<'marketingCampaigns'>['status']) => (status === 'active' ? 0 : status === 'draft' || status === 'paused' ? 1 : 2);
  const matches = rows
    .filter(row => row.status !== 'archived' && (!needle || [row.name, row.source, row.medium].some(field => field.toLowerCase().includes(needle))))
    .sort((a, b) => rank(a.status) - rank(b.status));
  return {
    more: matches.length > MAX_ROWS,
    campaigns: matches.slice(0, MAX_ROWS).map(row => ({ campaign_id: row._id, name: row.name, status: row.status, source: row.source, medium: row.medium })),
  };
}

/** Villas whose name or slug has the query; `public` false means a link to it can only be saved as a draft. */
async function findVillas(ctx: TaskReadCtx, query: string) {
  const needle = query.toLowerCase();
  const rows = await ctx.db.query('properties').take(VILLA_SCAN);
  const matches = rows.filter(row => !needle || row.name.toLowerCase().includes(needle) || row.slug.includes(needle));
  return { villas: matches.slice(0, MAX_ROWS).map(row => ({ villa_slug: row.slug, name: row.name, public: row.status === 'active' })) };
}

/** A query that could be a whole short link: lower-case letters, digits and hyphens, with or without its slash. */
const SLUG_LIKE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Staff links (never partners') whose name or short link has the query, newest first; the newest with no query. A
 * query that is a whole short link is also looked up exactly, however old the link. Says what each opens and suggests.
 */
async function findLinks(ctx: TaskReadCtx, query: string) {
  const needle = query.toLowerCase().replace(/^\//, '');
  const exact = SLUG_LIKE.test(needle) ? await ctx.db.query('marketingLinks').withIndex('by_slug', q => q.eq('slug', needle)).unique() : null;
  // Partner links have an affiliateId; reading only the ones without keeps many new partner links from hiding staff ones.
  const recent = await ctx.db.query('marketingLinks').withIndex('by_affiliateId', q => q.eq('affiliateId', undefined)).order('desc').take(LINK_SCAN);
  const matches = [
    ...(exact && !exact.affiliateId ? [exact] : []),
    ...recent.filter(row => row._id !== exact?._id && (!needle || row.name.toLowerCase().includes(needle) || row.slug.includes(needle))),
  ];
  return {
    more: matches.length > MAX_ROWS,
    links: await Promise.all(matches.slice(0, MAX_ROWS).map(async row => {
      const campaign = await ctx.db.get(row.campaignId);
      const coupon = row.couponId ? await ctx.db.get(row.couponId) : null;
      const opens = row.destination.kind === 'villa' ? `villa ${row.destination.propertySlug}` : row.destination.kind;
      return { short_link: `/${row.slug}`, name: row.name, status: row.status, campaign: campaign?.name ?? null, opens, coupon: coupon?.code ?? null, times_opened: row.opens };
    })),
  };
}

const searchArgs = v.object({ query: v.optional(v.string()) });
const searchParameters = (description: string) => ({
  type: 'object' as const,
  properties: { query: { type: 'string', description } },
  required: [],
  additionalProperties: false as const,
});

export const findCouponsTool: StaffReadTool = {
  name: 'find_coupons',
  description: 'Finds coupons by code (the code or its start, any case), or lists live coupons with no query. Each row: coupon_id, code, status (draft, active = live, paused, archived), discount, last_booking_day, last_stay_day, used and campaign. Up to 10; more true means there are others.',
  annotations: READ_FLAGS,
  args: searchArgs,
  toolParameters: searchParameters('A coupon code or its start, e.g. SONGKRAN.'),
  read: async (ctx, actor, search) => {
    await marketingActorFor(ctx, actor, 'view');
    return await findCoupons(ctx, queryArg(search));
  },
};

export const findCampaignsTool: StaffReadTool = {
  name: 'find_campaigns',
  description: 'Finds marketing campaigns by name, source or medium (part of a word is enough), live ones first; with no query, the newest. Each row: campaign_id, name, status (draft, active = live, paused, ended), source and medium. Archived campaigns are never listed. Up to 10; more true means there are others.',
  annotations: READ_FLAGS,
  args: searchArgs,
  toolParameters: searchParameters('Part of a campaign name, source or medium, e.g. Songkran or instagram.'),
  read: async (ctx, actor, search) => {
    await marketingActorFor(ctx, actor, 'view');
    return await findCampaigns(ctx, queryArg(search));
  },
};

export const findVillasTool: StaffReadTool = {
  name: 'find_villas',
  description: 'Finds the resort\'s villas by name (part of it is enough), or lists them with no query. Each row: villa_slug, name and public (false: not on the website yet, so a link to it is saved as a draft).',
  annotations: READ_FLAGS,
  args: searchArgs,
  toolParameters: searchParameters('Part of a villa name.'),
  read: async (ctx, actor, search) => {
    await marketingActorFor(ctx, actor, 'view');
    return await findVillas(ctx, queryArg(search));
  },
};

export const findLinksTool: StaffReadTool = {
  name: 'find_links',
  description: 'Finds tracking links by name or short link (part of it is enough), newest first; with no query, the newest. A whole short link (e.g. /songkran-ig) is found however old. Partner links are never listed. Each row: short_link, name, status (draft, active = live, paused, archived), campaign, opens, coupon and times_opened. Up to 10; more true means there are others. Use it to see whether a link already exists before making one.',
  annotations: READ_FLAGS,
  args: searchArgs,
  toolParameters: searchParameters('Part of a link name or short link, e.g. instagram.'),
  read: async (ctx, actor, search) => {
    await marketingActorFor(ctx, actor, 'view');
    return await findLinks(ctx, queryArg(search));
  },
};
