import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { appendRecordHistory } from '../audit/model';
import { marketingMutation, marketingQuery } from '../auth/model';
import { realPictures } from '../shared/pictures';
import { refuse } from '../shared/refuse';
import { programmeAt } from './private/programme';

/**
 * The owner's media kit (Marketing › Affiliates › Media kit). Photos come only from the
 * resort's own public property images, each with alt text and optional captions in the portal's
 * languages, in the owner's order. Partners read it through `portal.mediaKit`.
 */

const MAX_ITEMS = 60;
const PROPERTY_READ = 50;
const ALT_MAX = 200;
const CAPTION_MAX = 300;

const caption = v.object({ en: v.optional(v.string()), th: v.optional(v.string()), zh: v.optional(v.string()) });
type Caption = { en?: string; th?: string; zh?: string };

const item = v.object({
  id: v.id('partnerKitItems'), url: v.string(), propertyId: v.union(v.id('properties'), v.null()),
  propertyName: v.union(v.string(), v.null()), alt: v.string(), caption, order: v.number(),
});

async function kitItems(ctx: QueryCtx) {
  return ctx.db.query('partnerKitItems').withIndex('by_order').take(MAX_ITEMS + 1);
}

/** Trimmed alt text and captions, or a refusal in the owner's words. */
function cleanText(alt: string, text: Caption) {
  const cleanAlt = alt.trim().replace(/\s+/g, ' ');
  if (!cleanAlt || cleanAlt.length > ALT_MAX) refuse('INVALID_ALT', `Describe the photo in 1–${ALT_MAX} characters.`);
  const cleaned: Caption = {};
  for (const key of ['en', 'th', 'zh'] as const) {
    const value = text[key]?.trim().replace(/\s+/g, ' ');
    if (value && value.length > CAPTION_MAX) refuse('INVALID_CAPTION', `Keep each caption under ${CAPTION_MAX} characters.`);
    if (value) cleaned[key] = value;
  }
  return { alt: cleanAlt, caption: cleaned };
}

const history = (ctx: MutationCtx, id: Id<'partnerKitItems'>, actor: string, kind: string, before: unknown, after: unknown) =>
  appendRecordHistory(ctx, { entityType: 'partnerKitItem', entityId: id, actor, kind, before, after });

const snapshot = (row: Pick<Doc<'partnerKitItems'>, 'url' | 'alt' | 'caption' | 'order'>) =>
  ({ url: row.url, alt: row.alt, caption: row.caption, order: row.order });

/** The kit in order, whether partners see it now, and the property photos the owner can add. */
export const list = marketingQuery({
  permission: 'view',
  args: {},
  returns: v.object({
    enabled: v.boolean(), items: v.array(item), max: v.number(),
    photos: v.array(v.object({ propertyId: v.id('properties'), name: v.string(), urls: v.array(v.string()) })),
  }),
  handler: async (ctx) => {
    const [rows, inForce, properties] = await Promise.all([
      ctx.db.query('partnerKitItems').withIndex('by_order').take(MAX_ITEMS),
      // eslint-disable-next-line convex-queries/no-clock -- the programme settings in force now; opened now and then
      programmeAt(ctx, Date.now()),
      ctx.db.query('properties').withIndex('by_status', q => q.eq('status', 'active')).take(PROPERTY_READ),
    ]);
    const names = new Map(properties.map(property => [property._id, property.name]));
    return {
      enabled: inForce.settings.portal.mediaKit,
      max: MAX_ITEMS,
      items: rows.map(row => ({
        id: row._id, url: row.url, propertyId: row.propertyId ?? null, propertyName: row.propertyId ? names.get(row.propertyId) ?? null : null,
        alt: row.alt, caption: row.caption, order: row.order,
      })),
      photos: properties.map(property => ({ propertyId: property._id, name: property.name, urls: realPictures(property.images) })).filter(({ urls }) => urls.length),
    };
  },
});

/** Adds one of an active property's own photos to the end of the kit. */
export const add = marketingMutation({
  permission: 'partners',
  args: { propertyId: v.id('properties'), url: v.string(), alt: v.string(), caption },
  returns: v.id('partnerKitItems'),
  handler: async (ctx, args) => {
    const property = await ctx.db.get(args.propertyId);
    if (!property || property.status !== 'active' || !realPictures(property.images).includes(args.url))
      refuse('NOT_FOUND', 'Choose one of the villa’s published photos.');
    const rows = await kitItems(ctx);
    if (rows.length >= MAX_ITEMS) refuse('KIT_FULL', `The media kit holds up to ${MAX_ITEMS} photos. Remove one first.`);
    if (rows.some(row => row.url === args.url)) refuse('KIT_DUPLICATE', 'This photo is already in the media kit.');
    const text = cleanText(args.alt, args.caption);
    const fields = {
      url: args.url, propertyId: args.propertyId, ...text, order: (rows[rows.length - 1]?.order ?? 0) + 1,
      updatedAt: Date.now(), updatedByEmail: ctx.marketing.email,
    };
    const id = await ctx.db.insert('partnerKitItems', fields);
    await history(ctx, id, ctx.marketing.email, 'created', null, snapshot(fields));
    return id;
  },
});

/** Changes a photo's alt text and captions. */
export const update = marketingMutation({
  permission: 'partners',
  args: { id: v.id('partnerKitItems'), alt: v.string(), caption },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row) refuse('NOT_FOUND', 'This photo is no longer in the media kit.');
    const text = cleanText(args.alt, args.caption);
    await ctx.db.patch(row._id, { alt: text.alt, caption: text.caption, updatedAt: Date.now(), updatedByEmail: ctx.marketing.email });
    await history(ctx, row._id, ctx.marketing.email, 'updated', snapshot(row), snapshot({ ...row, ...text }));
    return null;
  },
});

/** Sets the kit's order: every photo in the kit, each once. */
export const reorder = marketingMutation({
  permission: 'partners',
  args: { ids: v.array(v.id('partnerKitItems')) },
  returns: v.null(),
  handler: async (ctx, { ids }) => {
    const rows = await kitItems(ctx);
    const known = new Set(rows.map(row => row._id));
    if (ids.length !== rows.length || new Set(ids).size !== ids.length || ids.some(id => !known.has(id)))
      refuse('KIT_CHANGED', 'The media kit changed. Reload and try again.');
    const now = Date.now();
    for (const [index, id] of ids.entries()) {
      const row = rows.find(candidate => candidate._id === id)!;
      if (row.order === index + 1) continue;
      await ctx.db.patch(id, { order: index + 1, updatedAt: now, updatedByEmail: ctx.marketing.email });
      await history(ctx, id, ctx.marketing.email, 'reordered', { order: row.order }, { order: index + 1 });
    }
    return null;
  },
});

/** Takes a photo out of the kit (the property's own photo is untouched). */
export const remove = marketingMutation({
  permission: 'partners',
  args: { id: v.id('partnerKitItems') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (!row) return null;
    await ctx.db.delete(id);
    await history(ctx, id, ctx.marketing.email, 'removed', snapshot(row), null);
    return null;
  },
});
