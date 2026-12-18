import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { appendRecordHistory } from '../audit/model';
import { internalAction, internalMutation, internalQuery, maintenancePaused, readStockPolicy, staffMutation } from '../auth/model';
import { readBranch, requireBranchAccess } from '../branches/model';
import { readEnv } from '../lib/env';
import { pushStaffLine, sendStaffEmail, staffNotifyConfigured } from '../messaging/model';
import { loadSettings } from '../settings/model';
import { resortTodayIso } from '../shared/time';
import { morningDigestOn } from './private/stockAccess';
import {
  digestRecipients, digestWanted, emptyDigestSection, readExpiryLots, readReorderAlerts, renderStockDigest, type DigestSections,
} from './private/stockDigest';
import { stockError } from './private/stockLedger';
import { stockDigestSection } from './stockCoreTables';

/** Active branches started per page of the morning run. */
const BRANCH_PAGE = 50;
/** Spacing between branches' digests, so a morning of many branches stays inside the email provider's rate limit. */
const BRANCH_SPACING_MS = 1_000;
const delivery = v.union(v.literal('sent'), v.literal('skipped'), v.literal('failed'));

/**
 * The 08:00 Asia/Bangkok run (crons.ts). Starts one digest per active branch for today's Bangkok day, a page of
 * branches at a time. Each branch reads its own stock in scheduled pages, so no single call reads them all.
 */
export const start = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), now: v.optional(v.number()), started: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (maintenancePaused()) return null;
    const now = args.now ?? Date.now();
    const day = resortTodayIso(now);
    const started = args.started ?? 0;
    const page = await ctx.db.query('branches').withIndex('by_state', q => q.eq('state', 'active'))
      .paginate({ numItems: BRANCH_PAGE, cursor: args.cursor ?? null });
    for (const [index, branch] of page.page.entries()) {
      await ctx.scheduler.runAfter((started + index) * BRANCH_SPACING_MS, internal.commerce.stockDigest.collect, {
        branchId: branch._id, day, now, cursor: null, low: emptyDigestSection(), out: emptyDigestSection(),
      });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.commerce.stockDigest.start, { cursor: page.continueCursor, now, started: started + page.page.length });
    }
    return null;
  },
});

/**
 * One branch's digest: a page of reorder points per call (low and out carried forward), then its expiring and
 * expired lots. A branch with nothing to report, nobody to tell or no channel set up writes nothing. Otherwise
 * one row per branch and Bangkok day is the claim, and the send is scheduled once with it.
 */
export const collect = internalMutation({
  args: {
    branchId: v.id('branches'), day: v.string(), now: v.number(), cursor: v.union(v.string(), v.null()),
    low: stockDigestSection, out: stockDigestSection,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { branchId, day, now } = args;
    if (args.cursor === null && !(await digestWanted(ctx, branchId, day))) return null;
    const page = await readReorderAlerts(ctx, branchId, args.cursor, { low: args.low, out: args.out });
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.commerce.stockDigest.collect, { ...args, cursor: page.continueCursor, low: page.low, out: page.out });
      return null;
    }
    const [expired, expiring] = await Promise.all([readExpiryLots(ctx, branchId, 'expired', now), readExpiryLots(ctx, branchId, 'week', now)]);
    const sections: DigestSections = { low: page.low, out: page.out, expiring, expired };
    if (Object.values(sections).every(section => section.total === 0)) return null;
    // Again at the claim: the switch, or another run for the same day, may have moved while the pages ran.
    if (!(await digestWanted(ctx, branchId, day))) return null;
    const recipients = await digestRecipients(ctx, branchId);
    if (!recipients.length) {
      console.warn(`No stock lead or buyer with an email at branch ${branchId}; skipping the morning stock digest`);
      return null;
    }
    if (!staffNotifyConfigured()) {
      console.warn('Neither staff email nor staff LINE is configured; skipping the morning stock digest');
      return null;
    }
    const digestId = await ctx.db.insert('stockDigests', { branchId, day, createdAt: Date.now(), status: 'queued', recipients, ...sections });
    await ctx.scheduler.runAfter(0, internal.commerce.stockDigest.send, { digestId });
    return null;
  },
});

type QueuedDigest = Pick<Doc<'stockDigests'>, 'day' | 'recipients'> & DigestSections & { branchName: string };

/** A claimed digest that has not been sent, with its branch's name; null once sent or gone. */
export const queued = internalQuery({
  args: { digestId: v.id('stockDigests') },
  handler: async (ctx, { digestId }): Promise<QueuedDigest | null> => {
    const digest = await ctx.db.get(digestId);
    if (digest?.status !== 'queued') return null;
    const branch = await readBranch(ctx, digest.branchId);
    const { day, recipients, low, out, expiring, expired } = digest;
    return { branchName: branch?.name ?? 'your branch', day, recipients, low, out, expiring, expired };
  },
});

/** Sends a claimed digest once: one email to the branch's leads and buyers, one message to the staff LINE. */
export const send = internalAction({
  args: { digestId: v.id('stockDigests') },
  returns: v.null(),
  handler: async (ctx, { digestId }) => {
    const digest: QueuedDigest | null = await ctx.runQuery(internal.commerce.stockDigest.queued, { digestId });
    if (!digest) return null;
    const siteUrl = readEnv('SITE_URL')?.trim().replace(/\/+$/, '') || undefined;
    if (!siteUrl) console.warn('SITE_URL not configured, the morning stock digest will not include links');
    const settings = await loadSettings(ctx);
    const content = renderStockDigest(digest, siteUrl);
    const email = await sendStaffEmail(settings, { to: digest.recipients, subject: content.subject, html: content.html }, 'morning stock digest email');
    const line = await pushStaffLine(content.text, 'morning stock digest LINE message');
    await ctx.runMutation(internal.commerce.stockDigest.markSent, { digestId, email, line });
    return null;
  },
});

export const markSent = internalMutation({
  args: { digestId: v.id('stockDigests'), email: delivery, line: delivery },
  returns: v.null(),
  handler: async (ctx, { digestId, email, line }) => {
    await ctx.db.patch(digestId, { status: 'sent', email, line, sentAt: Date.now() });
    return null;
  },
});

/** The owner's morning digest switch for one branch (absent = on), a save on the shared stock policy row. */
export const setMorningDigest = staffMutation({
  capability: 'manageTeam', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), enabled: v.boolean(), expectedRevision: v.number() },
  returns: v.number(),
  handler: async (ctx, { branchId, enabled, expectedRevision }) => {
    await requireBranchAccess(ctx, ctx.staff, branchId);
    const current = await readStockPolicy(ctx, branchId);
    if ((current?.revision ?? 0) !== expectedRevision) stockError('STALE_STOCK_POLICY', 'This branch policy changed. Reload and try again.');
    const before = morningDigestOn(current);
    if (before === enabled) return expectedRevision;
    const values = { morningDigest: enabled, revision: expectedRevision + 1, changedBy: ctx.staff.tokenIdentifier, changedAt: Date.now() };
    if (current) await ctx.db.patch(current._id, values);
    else await ctx.db.insert('stockBranchPolicies', { ...values, branchId, directOrder: false, directReceipt: false });
    await appendRecordHistory(ctx, {
      entityType: 'stockBranchPolicy', entityId: branchId, actor: ctx.staff.email, kind: 'stock_digest_changed',
      before: { morningDigest: before }, after: { morningDigest: enabled },
    });
    return values.revision;
  },
});
