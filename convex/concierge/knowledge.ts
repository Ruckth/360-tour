import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { adminMutation, adminQuery, internalMutation, type MutationCtx, type QueryCtx } from '../auth/model';
import { normalizeSuggestedQuestion } from '../shared/chatSuggestions';
import { recordedPagePath } from '../shared/secretLinks';
import { currentClaim, durableTurnValidator } from '../messaging/model';
import { queueStaffAlert } from '../messaging/model';
import { groupUnknownQuestions } from './knowledgeGrouping';
import { refuse } from '../shared/refuse';

const unknownQuestionStatusValidator = v.union(
  v.literal('all'),
  v.literal('new'),
  v.literal('resolved'),
  v.literal('ignored')
);

function sanitizeRequiredText(value: string, field: string, maxLength: number) {
  const trimmed = value.trim();
  if (!trimmed) refuse('refused', `${field} is required`);
  if (trimmed.length > maxLength) refuse('refused', `${field} must be ${maxLength} characters or fewer`);
  return trimmed;
}

function sanitizeOptionalText(value: string | undefined, maxLength: number) {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) return trimmed.slice(0, maxLength);
  return trimmed;
}

function normalizeQuestion(value: string) {
  return normalizeSuggestedQuestion(value);
}

async function resolveSessionProperty(
  ctx: QueryCtx | MutationCtx,
  session: Doc<'conversations'> | null,
  propertySlug?: string
) {
  if (!propertySlug?.trim() && session?.propertyId) {
    return {
      propertyId: session.propertyId,
      propertySlug: session.propertySlug
    };
  }
  const slug = propertySlug?.trim() || session?.propertySlug;
  if (!slug) return { propertyId: undefined, propertySlug: session?.propertySlug ?? propertySlug };
  const property = await ctx.db
    .query('properties')
    .withIndex('by_slug', (q) => q.eq('slug', slug))
    .unique();
  return {
    propertyId: property?._id,
    propertySlug: slug
  };
}

export async function reopenUnknownQuestion(ctx: MutationCtx, unknownQuestionId: Id<'chatUnknownQuestions'>) {
  await ctx.db.patch(unknownQuestionId, {
    status: 'new',
    resolvedFactId: undefined,
    resolvedSource: undefined,
    resolvedAt: undefined,
    ignoredAt: undefined,
    updatedAt: Date.now()
  });
}

export const recordUnknownQuestion = internalMutation({
  args: {
    durableTurn: v.optional(durableTurnValidator),
    sessionId: v.optional(v.id('conversations')),
    replyToMessageId: v.optional(v.id('messages')),
    userQuestion: v.string(),
    detectedTopic: v.optional(v.string()),
    pageUrl: v.optional(v.string()),
    propertySlug: v.optional(v.string())
  },
  handler: async (ctx, args) => {
    if (args.durableTurn) { const event = await currentClaim(ctx, args.durableTurn.eventId, args.durableTurn.claimToken); if (event.sessionId !== args.sessionId) throw new Error('Turn conversation mismatch'); } // invariant-only: AI turn plumbing
    const userQuestion = sanitizeRequiredText(args.userQuestion, 'Question', 1000);
    const normalizedQuestion = normalizeQuestion(userQuestion);
    if (!normalizedQuestion) refuse('refused', 'Question is required');

    const session = args.sessionId ? await ctx.db.get(args.sessionId) : null;
    const { propertyId, propertySlug } = await resolveSessionProperty(ctx, session, args.propertySlug);
    const now = Date.now();
    if (args.sessionId && session) await queueStaffAlert(ctx, args.sessionId, userQuestion, args.replyToMessageId);

    if (args.sessionId) {
      const existingRows = await ctx.db
        .query('chatUnknownQuestions')
        .withIndex('by_sessionId_and_normalizedQuestion', (q) =>
          q.eq('sessionId', args.sessionId).eq('normalizedQuestion', normalizedQuestion)
        )
        .take(10);
      const existing = existingRows.find((row) => row.status === 'new');
      if (existing) {
        await ctx.db.patch(existing._id, {
          detectedTopic: sanitizeOptionalText(args.detectedTopic, 80) ?? existing.detectedTopic,
          updatedAt: now
        });
        return existing._id;
      }
    }

    return await ctx.db.insert('chatUnknownQuestions', {
      propertyId,
      propertySlug,
      sessionId: args.sessionId,
      userQuestion,
      normalizedQuestion,
      detectedTopic: sanitizeOptionalText(args.detectedTopic, 80),
      userId: session?.visitorId,
      // Only a pathname (a secret-link page as its template), whatever the caller passed.
      pageUrl: recordedPagePath(args.pageUrl ?? session?.currentPath, 500),
      status: 'new',
      adminNotified: false,
      createdAt: now,
      updatedAt: now
    });
  }
});

// ---------------------------------------------------------------------------
// Bulk review: grouped unknown questions, pending variant queue, answer status.
// ---------------------------------------------------------------------------

const UNKNOWN_GROUP_SCAN_LIMIT = 500;

const BULK_GROUP_LIMIT = 100;

const BULK_GROUP_ROW_LIMIT = 100;

const BULK_ID_LIMIT = 200;

type UnknownStatus = 'new' | 'resolved' | 'ignored';

function bulkIds<T>(ids: T[], limit = BULK_ID_LIMIT) {
  const unique = [...new Set(ids)];
  if (unique.length > limit) refuse('refused', `Select ${limit} or fewer at a time`);
  return unique;
}

function groupKeys(normalizedQuestions: string[]) {
  return bulkIds(normalizedQuestions.map((key) => key.trim()).filter(Boolean), BULK_GROUP_LIMIT);
}

async function unknownsInGroup(ctx: QueryCtx, status: UnknownStatus, normalizedQuestion: string, limit = BULK_GROUP_ROW_LIMIT) {
  return await ctx.db
    .query('chatUnknownQuestions')
    .withIndex('by_status_and_normalizedQuestion', (q) =>
      q.eq('status', status).eq('normalizedQuestion', normalizedQuestion)
    )
    .take(limit);
}

const REMAINING_COUNT_LIMIT = BULK_GROUP_ROW_LIMIT;

/** Bounded pending count; a positive lower bound lets the UI offer another 100-row batch. */
async function remainingInGroups(ctx: QueryCtx, keys: string[], statuses: UnknownStatus[]) {
  let remaining = 0;
  groups: for (const key of keys) {
    for (const status of statuses) {
      if (remaining > REMAINING_COUNT_LIMIT) break groups;
      const rows = await ctx.db
        .query('chatUnknownQuestions')
        .withIndex('by_status_and_normalizedQuestion', (q) => q.eq('status', status).eq('normalizedQuestion', key))
        .take(REMAINING_COUNT_LIMIT + 1 - remaining);
      remaining += rows.length;
    }
  }
  return {
    remaining: Math.min(remaining, REMAINING_COUNT_LIMIT),
    remainingIsLowerBound: remaining > REMAINING_COUNT_LIMIT,
    hasMore: remaining > 0
  };
}

function newReportsByProperty(rows: readonly Doc<'chatUnknownQuestions'>[]) {
  const counts = new Map<Id<'properties'> | undefined, number>();
  for (const row of rows) if (row.status === 'new') counts.set(row.propertyId, (counts.get(row.propertyId) ?? 0) + 1);
  return [...counts].map(([propertyId, count]) => (propertyId ? { propertyId, count } : { count }));
}

/**
 * Unknown questions grouped by identical (normalized) text, most-asked first. Scans the newest
 * rows for the filter; `truncated` says older rows were left out.
 */
export const adminListUnknownGroups = adminQuery({
  args: {
    status: v.optional(unknownQuestionStatusValidator),
    search: v.optional(v.string())
  },
  handler: async (ctx, args) => {
    // Guests' own words from chats: closed with the chats for someone whose list opens only today's customers.
    if (!ctx.operationsAccess.capabilities.chats) return { groups: [], truncated: false };
    const status = args.status ?? 'new';
    const search = args.search?.trim();
    const rows = search
      ? await ctx.db
        .query('chatUnknownQuestions')
        .withSearchIndex('search_userQuestion', (q) =>
          status === 'all'
            ? q.search('userQuestion', search)
            : q.search('userQuestion', search).eq('status', status)
        )
        .take(UNKNOWN_GROUP_SCAN_LIMIT)
      : status === 'all'
        ? await ctx.db
          .query('chatUnknownQuestions')
          .withIndex('by_createdAt')
          .order('desc')
          .take(UNKNOWN_GROUP_SCAN_LIMIT)
        : await ctx.db
          .query('chatUnknownQuestions')
          .withIndex('by_status_and_createdAt', (q) => q.eq('status', status))
          .order('desc')
          .take(UNKNOWN_GROUP_SCAN_LIMIT);

    const channels = new Map<Id<'conversations'>, Promise<string | undefined>>();
    const channelFor = (sessionId: Id<'conversations'>) => {
      let channel = channels.get(sessionId);
      if (!channel) {
        channel = ctx.db.get(sessionId).then((session) => session?.channel);
        channels.set(sessionId, channel);
      }
      return channel;
    };

    const groups = await Promise.all(
      groupUnknownQuestions(rows).map(async (group) => {
        const latest = group.latest;
        const [groupChannels, property, resolvedFact] = await Promise.all([
          Promise.all(group.rows.map((row) => (row.sessionId ? channelFor(row.sessionId) : undefined))),
          latest.propertyId ? ctx.db.get(latest.propertyId) : Promise.resolve(null),
          latest.resolvedFactId ? ctx.db.get(latest.resolvedFactId) : Promise.resolve(null)
        ]);
        return {
          normalizedQuestion: group.normalizedQuestion,
          count: group.count,
          counts: group.counts,
          latestAt: group.latestAt,
          channels: [...new Set(groupChannels.filter((channel): channel is string => Boolean(channel)))],
          // Property scope of the group's new reports, so the picker can label a property-scoped fact
          // that would resolve only part of a mixed-property group (the server resolves by scope).
          newByProperty: newReportsByProperty(group.rows),
          latest: {
            ...latest,
            propertyName: property?.name,
            propertySlug: latest.propertySlug ?? property?.slug,
            resolvedFactTitle: resolvedFact?.title,
            resolvedSource: latest.resolvedSource
          }
        };
      })
    );
    return { groups, truncated: rows.length === UNKNOWN_GROUP_SCAN_LIMIT };
  }
});

/** Ignores at most 100 "new" reports across the groups. Returns bounded IDs for Undo. */
export const adminIgnoreUnknownGroups = adminMutation({
  args: { normalizedQuestions: v.array(v.string()) },
  handler: async (ctx, args) => {
    const now = Date.now();
    const unknownQuestionIds: Id<'chatUnknownQuestions'>[] = [];
    const keys = groupKeys(args.normalizedQuestions);
    for (const key of keys) {
      const budget = BULK_GROUP_ROW_LIMIT - unknownQuestionIds.length;
      if (budget === 0) break;
      for (const row of await unknownsInGroup(ctx, 'new', key, budget)) {
        await ctx.db.patch(row._id, { status: 'ignored', ignoredAt: now, updatedAt: now });
        unknownQuestionIds.push(row._id);
      }
    }
    return { ignored: unknownQuestionIds.length, unknownQuestionIds, ...await remainingInGroups(ctx, keys, ['new']) };
  }
});

/** Reopens at most 100 resolved/ignored reports across groups and explicit Undo IDs. */
export const adminReopenUnknownGroups = adminMutation({
  args: {
    normalizedQuestions: v.optional(v.array(v.string())),
    unknownQuestionIds: v.optional(v.array(v.id('chatUnknownQuestions')))
  },
  handler: async (ctx, args) => {
    const keys = groupKeys(args.normalizedQuestions ?? []);
    if ((args.unknownQuestionIds?.length ?? 0) > BULK_GROUP_ROW_LIMIT) {
      refuse('refused', `Reopen ${BULK_GROUP_ROW_LIMIT} or fewer report IDs at a time`);
    }
    const reopenedIds = new Set<Id<'chatUnknownQuestions'>>();
    for (const id of bulkIds(args.unknownQuestionIds ?? [], BULK_GROUP_ROW_LIMIT)) {
      const row = await ctx.db.get(id);
      if (!row || row.status === 'new') continue;
      await reopenUnknownQuestion(ctx, row._id);
      reopenedIds.add(row._id);
    }
    for (const key of keys) {
      for (const status of ['resolved', 'ignored'] as const) {
        const budget = BULK_GROUP_ROW_LIMIT - reopenedIds.size;
        if (budget === 0) break;
        for (const row of await unknownsInGroup(ctx, status, key, budget)) {
          await reopenUnknownQuestion(ctx, row._id);
          reopenedIds.add(row._id);
        }
      }
      if (reopenedIds.size === BULK_GROUP_ROW_LIMIT) break;
    }
    return { reopened: reopenedIds.size, ...await remainingInGroups(ctx, keys, ['resolved', 'ignored']) };
  }
});
