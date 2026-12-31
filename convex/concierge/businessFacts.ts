import { paginationOptsValidator } from 'convex/server';
import { isRetiredPolicyFixture, RETIRED_POLICY_FACTS } from '../shared/retiredPolicyFacts';
import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { adminMutation, adminQuery, canAccessResortDesk, internalQuery, type MutationCtx, type QueryCtx } from '../auth/model';
import { refuse } from '../shared/refuse';

const status = v.union(v.literal('draft'), v.literal('approved'), v.literal('archived'));

const structuredSourceValidator = v.union(
  v.literal('settings'),
  v.literal('property_details'),
  v.literal('services'),
  v.literal('pricing_availability')
);

/** Bounded per call so a large unknown group is resolved in verifiable batches. */
const RESOLVE_GROUP_LIMIT = 100;

const RESOLVE_ROW_LIMIT = 100;

function unresolvedReports(ctx: MutationCtx, key: string, propertyId?: Id<'properties'>) {
  const rows = ctx.db.query('chatUnknownQuestions');
  return propertyId
    ? rows.withIndex('by_status_and_normalizedQuestion_and_propertyId', q =>
      q.eq('status', 'new').eq('normalizedQuestion', key).eq('propertyId', propertyId))
    : rows.withIndex('by_status_and_normalizedQuestion', q =>
      q.eq('status', 'new').eq('normalizedQuestion', key));
}

function text(value: string, label: string, limit: number) {
  const clean = value.trim();
  if (!clean || clean.length > limit) refuse('refused', `${label} must contain 1–${limit} characters`);
  return clean;
}

export const adminList = adminQuery({
  args: { paginationOpts: paginationOptsValidator, status: v.optional(status) },
  handler: async (ctx, args) => {
    const rows = args.status
      ? ctx.db.query('businessFacts').withIndex('by_status_and_updatedAt', q => q.eq('status', args.status!))
      : ctx.db.query('businessFacts');
    return await rows.order('desc').paginate(args.paginationOpts);
  }
});

export const adminSave = adminMutation({
  args: {
    factId: v.optional(v.id('businessFacts')),
    expectedRevision: v.optional(v.number()),
    title: v.string(), body: v.string(), searchText: v.string(), source: v.string(),
    propertyId: v.optional(v.id('properties')), status,
    unknownQuestionId: v.optional(v.id('chatUnknownQuestions'))
  },
  handler: async (ctx, args) => saveBusinessFact(ctx, ctx.admin.email, args)
});

/** The four text fields as they are stored: trimmed, required and within their limits. */
export function businessFactText(args: { title: string; body: string; searchText: string; source: string }) {
  return {
    title: text(args.title, 'Title', 160), body: text(args.body, 'Fact', 2400),
    searchText: text(args.searchText, 'English search terms', 1200),
    source: text(args.source, 'Source', 500)
  };
}

/** Create or edit a fact, and optionally resolve one missing-information report with it (the screen's save and Ask AI). */
export async function saveBusinessFact(ctx: MutationCtx, adminEmail: string, args: {
  factId?: Id<'businessFacts'>; expectedRevision?: number; title: string; body: string; searchText: string; source: string;
  propertyId?: Id<'properties'>; status: Doc<'businessFacts'>['status']; unknownQuestionId?: Id<'chatUnknownQuestions'>;
}): Promise<Id<'businessFacts'>> {
  const existing = args.factId ? await ctx.db.get(args.factId) : null;
  if (args.factId && !existing) refuse('not_found', 'Fact not found');
  if (existing && args.expectedRevision !== existing.revision) refuse('refused', 'This fact changed. Reload before saving.');
  if (args.propertyId) {
    const property = await ctx.db.get(args.propertyId);
    if (!property || (args.status !== 'archived' && property.status !== 'active')) refuse('refused', 'Choose an active property');
  }
  const fields = {
    ...businessFactText(args), propertyId: args.propertyId,
    status: args.status, revision: (existing?.revision ?? 0) + 1,
    updatedAt: Date.now(), updatedByAdminEmail: adminEmail
  };
  const factId = existing
    ? (await ctx.db.patch(existing._id, fields), existing._id)
    : await ctx.db.insert('businessFacts', { ...fields, createdAt: Date.now(), createdByAdminEmail: adminEmail });
  if (args.unknownQuestionId) {
    const unknown = await ctx.db.get(args.unknownQuestionId);
    if (!unknown) refuse('not_found', 'Missing-information report not found');
    if (args.status !== 'approved') refuse('refused', 'Approve the fact before resolving missing information');
    if (args.propertyId && unknown.propertyId !== args.propertyId) refuse('refused', 'The fact must apply to the reported property');
    await resolveReportWithFact(ctx, unknown._id, factId);
  }
  return factId;
}

export async function resolveReportWithFact(ctx: MutationCtx, reportId: Id<'chatUnknownQuestions'>, factId: Id<'businessFacts'>) {
  await ctx.db.patch(reportId, {
    status: 'resolved', resolvedFactId: factId, resolvedSource: undefined, resolvedAt: Date.now(), updatedAt: Date.now(), ignoredAt: undefined
  });
}

/** Session authorization and real property scope are resolved server-side, never from a user ID. */
export const search = internalQuery({
  args: { sessionId: v.id('conversations'), query: v.string(), propertySlug: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.aiPaused) refuse('refused', 'No active AI session');
    return await searchApprovedFacts(ctx, { query: args.query, propertySlug: args.propertySlug ?? session.propertySlug });
  }
});

/** Read-only search of approved facts; a villa fact overrides the general fact on the same title. */
export async function searchApprovedFacts(ctx: QueryCtx, args: { query: string; propertySlug?: string }) {
    const queryText = text(args.query, 'Search query', 500);
    // Marks belong to the letters: Thai vowels and tones, Hindi signs.
    const terms = queryText.match(/[\p{L}\p{M}\p{N}]+/gu)?.filter(term => term.length <= 32).slice(0, 16).join(' ') ?? '';
    if (!terms) return { facts: [], noMatch: true };
    const slug = args.propertySlug;
    const property = slug ? await ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', slug)).unique() : null;
    if (slug && (!property || property.status !== 'active')) refuse('refused', 'Unknown active property');
    // A few extra rows, so retired fixtures still stored on a deployment never take a real fact's place.
    const candidates = 6 + RETIRED_POLICY_FACTS.length;
    const scoped = property ? await ctx.db.query('businessFacts').withSearchIndex('search_text', q =>
      q.search('searchText', terms).eq('status', 'approved').eq('propertyId', property._id)
    ).take(candidates) : [];
    const global = await ctx.db.query('businessFacts').withSearchIndex('search_text', q =>
      q.search('searchText', terms).eq('status', 'approved').eq('propertyId', undefined)
    ).take(candidates);
    // Property facts override global facts on the same maintained subject (title). Retired AI-eval policy
    // fixtures never answer: guest policy comes only from Settings (shared/retiredPolicyFacts, W11).
    const subjects = new Set(scoped.map(fact => fact.title.trim().toLowerCase()));
    const selected: Doc<'businessFacts'>[] = [...scoped, ...global.filter(fact => !subjects.has(fact.title.trim().toLowerCase()))]
      .filter(fact => !isRetiredPolicyFixture(fact)).slice(0, 6);
    let remaining = 8000; // Conservative character cap in addition to bounded rows/body size.
    const facts = selected.flatMap(fact => {
      const size = fact.title.length + fact.body.length + fact.source.length;
      if (size > remaining) return [];
      remaining -= size;
      return [{
        factId: fact._id, title: fact.title, body: fact.body, source: fact.source, revision: fact.revision,
        updatedAt: fact.updatedAt, propertySlug: fact.propertyId ? property?.slug : null
      }];
    });
    return { facts, noMatch: facts.length === 0 };
}

/** More than a resort keeps; the newest are read and the picker says when some are left out. */
const REPLY_FACTS = 100;

/**
 * “Answer…” in the reply box (363): the approved facts, for whoever may answer chats, asked when the picker opens. In a
 * villa's chat, that villa's fact stands for the general one of the same title and no other villa's is offered.
 */
export const forReply = adminQuery({
  args: { sessionId: v.id('conversations') },
  handler: async (ctx, args) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    const session = await ctx.db.get(args.sessionId);
    const slug = session?.propertySlug;
    const property = slug ? await ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', slug)).unique() : null;
    const rows = await ctx.db.query('businessFacts').withIndex('by_status_and_updatedAt', q => q.eq('status', 'approved'))
      .order('desc').take(REPLY_FACTS + 1);
    const villas = new Map<Id<'properties'>, Doc<'properties'> | null>();
    for (const id of new Set(rows.flatMap(fact => fact.propertyId ?? []))) villas.set(id, await ctx.db.get(id));
    // A villa guests can't see gives no facts, as for the AI: not in its own chat, nor in one about another villa or none.
    const read = rows.slice(0, REPLY_FACTS).filter(fact => !isRetiredPolicyFixture(fact)
      && (!fact.propertyId || villas.get(fact.propertyId)?.status === 'active' && (!property || fact.propertyId === property._id)));
    const subject = (fact: Doc<'businessFacts'>) => fact.title.trim().toLowerCase();
    const own = new Set(read.flatMap(fact => property && fact.propertyId ? [subject(fact)] : []));
    return {
      more: rows.length > REPLY_FACTS,
      facts: read.filter(fact => fact.propertyId || !own.has(subject(fact))).map(fact => ({
        factId: fact._id, title: fact.title, body: fact.body, terms: fact.searchText,
        villa: fact.propertyId ? villas.get(fact.propertyId)?.name : undefined
      }))
    };
  }
});

/** Change a fact's status with a revision check, bumping the revision so stale editors are rejected. */
export const adminSetStatus = adminMutation({
  args: { factId: v.id('businessFacts'), status, expectedRevision: v.number() },
  handler: async (ctx, args) => {
    const admin = ctx.admin;
    const existing = await ctx.db.get(args.factId);
    if (!existing) refuse('not_found', 'Fact not found');
    if (args.expectedRevision !== existing.revision) refuse('refused', 'This fact changed. Reload before saving.');
    return await setBusinessFactStatus(ctx, admin.email, existing, args.status);
  }
});

export async function setBusinessFactStatus(ctx: MutationCtx, adminEmail: string, existing: Doc<'businessFacts'>, next: Doc<'businessFacts'>['status']) {
  await ctx.db.patch(existing._id, { status: next, revision: existing.revision + 1, updatedAt: Date.now(), updatedByAdminEmail: adminEmail });
  return { status: next, revision: existing.revision + 1 };
}

/**
 * Resolve the "new" unknown questions in the given groups by pointing them at one approved fact
 * OR a current structured source. Exactly one of factId / structuredSource is required. A
 * property-scoped fact may only resolve unknowns reported for that property; a global fact may
 * resolve any. Bounded per call so each batch can be verified before the next.
 */
export const adminResolveUnknownGroups = adminMutation({
  args: {
    normalizedQuestions: v.array(v.string()),
    factId: v.optional(v.id('businessFacts')),
    structuredSource: v.optional(structuredSourceValidator)
  },
  handler: async (ctx, args) => {
    if ((args.factId === undefined) === (args.structuredSource === undefined)) {
      refuse('refused', 'Provide exactly one of a fact or a structured source');
    }

    let fact: Doc<'businessFacts'> | null = null;
    if (args.factId) {
      fact = await ctx.db.get(args.factId);
      if (!fact) refuse('not_found', 'Fact not found');
      if (fact.status !== 'approved') refuse('refused', 'Approve the fact before resolving missing information');
    }

    const keys = [...new Set(args.normalizedQuestions.map(key => key.trim()).filter(Boolean))];
    if (keys.length > RESOLVE_GROUP_LIMIT) refuse('refused', `Select ${RESOLVE_GROUP_LIMIT} or fewer groups at a time`);

    const now = Date.now();
    const unknownQuestionIds: Id<'chatUnknownQuestions'>[] = [];
    for (const key of keys) {
      const budget = RESOLVE_ROW_LIMIT - unknownQuestionIds.length;
      if (budget === 0) break;
      const rows = await unresolvedReports(ctx, key, fact?.propertyId).take(budget);
      for (const row of rows) {
        await ctx.db.patch(row._id, {
          status: 'resolved',
          resolvedFactId: args.factId,
          resolvedSource: args.structuredSource,
          resolvedAt: now,
          ignoredAt: undefined,
          updatedAt: now
        });
        unknownQuestionIds.push(row._id);
      }
    }

    let remaining = 0;
    for (const key of keys) {
      const budget = RESOLVE_ROW_LIMIT + 1 - remaining;
      if (budget === 0) break;
      remaining += (await unresolvedReports(ctx, key, fact?.propertyId).take(budget)).length;
    }

    // Count at most one more than the batch budget: zero proves completion; larger groups
    // expose an honest lower bound without scanning their whole backlog. Returned IDs stay
    // small enough for Convex serialization and the existing adminReopenUnknownGroups undo.
    return {
      resolved: unknownQuestionIds.length,
      remaining: Math.min(remaining, RESOLVE_ROW_LIMIT),
      remainingIsLowerBound: remaining > RESOLVE_ROW_LIMIT,
      hasMore: remaining > 0,
      unknownQuestionIds
    };
  }
});
