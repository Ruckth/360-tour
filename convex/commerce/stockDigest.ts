import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { internalAction, internalMutation, internalQuery, maintenancePaused, staffMutation, staffQuery } from '../auth/model';
import { readBranch, requireBranchAccess } from '../branches/model';
import {
  pushStaffLine, sendStaffEmail, staffEmailConfigured, staffLineConfigured, staffLink, type StaffDelivery,
} from '../messaging/model';
import { loadSettings } from '../settings/model';
import { resortTodayIso } from '../shared/time';
import { morningDigestOn, readPolicyForSave, writeStockPolicy } from './private/stockAccess';
import {
  digestNow, digestRecipients, digestWanted, emptyDigestSection, readExpiryLots, readReorderAlerts, readUntrackedLots, stillRecipients,
} from './private/stockDigest';
import { digestHasNews, renderStockDigest, type DigestSections } from './private/stockDigestText';
import { stockDigestRequestItem, stockDigestSection } from './stockCoreTables';

/** Active branches started per page of the morning run. */
const BRANCH_PAGE = 50;
/** Spacing between branches' digests, so a morning of many branches stays inside the email provider's rate limit. */
const BRANCH_SPACING_MS = 1_000;
const delivery = v.union(v.literal('sent'), v.literal('skipped'), v.literal('failed'));
/** How long a claimed digest waits before trying again while maintenance is on. */
const MAINTENANCE_RETRY_MS = 15 * 60_000;

/**
 * The 08:00 Asia/Bangkok run (crons.ts). Starts one digest per active branch for today's Bangkok day, a page of
 * branches at a time. Each branch reads its own stock in scheduled pages, so no single call reads them all.
 * A deployment with neither staff email nor staff LINE set up reads nothing.
 */
export const start = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), now: v.optional(v.number()), started: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (maintenancePaused()) return null;
    if (!staffEmailConfigured() && !staffLineConfigured()) {
      console.warn('Neither staff email nor staff LINE is configured; skipping the morning stock digest');
      return null;
    }
    const now = args.now ?? Date.now();
    const day = resortTodayIso(now);
    const started = args.started ?? 0;
    const page = await ctx.db.query('branches').withIndex('by_state', q => q.eq('state', 'active'))
      .paginate({ numItems: BRANCH_PAGE, cursor: args.cursor ?? null });
    for (const [index, branch] of page.page.entries()) {
      await ctx.scheduler.runAfter((started + index) * BRANCH_SPACING_MS, internal.commerce.stockDigest.collect, {
        branchId: branch._id, day, now, cursor: null, low: emptyDigestSection(), out: emptyDigestSection(), request: [],
      });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.commerce.stockDigest.start, { cursor: page.continueCursor, now, started: started + page.page.length });
    }
    return null;
  },
});

/**
 * One branch's digest: a page of reorder points per call (low, out and the request list carried forward), then its
 * expired, expiring and placeholder lots. A branch with nothing to report, or no way to tell anyone, writes nothing.
 * Otherwise one row per branch and Bangkok day is the claim, and the send is scheduled once with it. With no lead
 * or buyer to email, the staff LINE still gets it.
 */
export const collect = internalMutation({
  args: {
    branchId: v.id('branches'), day: v.string(), now: v.number(), cursor: v.union(v.string(), v.null()),
    low: stockDigestSection, out: stockDigestSection, request: v.array(stockDigestRequestItem),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Maintenance stops a digest that hasn't claimed its day yet; one that has waits in `send`.
    if (maintenancePaused()) return null;
    const { branchId, day, now } = args;
    if (args.cursor === null && !(await digestWanted(ctx, branchId, day))) return null;
    const page = await readReorderAlerts(ctx, branchId, args.cursor, { low: args.low, out: args.out, request: args.request });
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.commerce.stockDigest.collect, {
        ...args, cursor: page.continueCursor, low: page.low, out: page.out, request: page.request,
      });
      return null;
    }
    const [expired, expiring, untracked] = await Promise.all([
      readExpiryLots(ctx, branchId, 'expired', now), readExpiryLots(ctx, branchId, 'week', now), readUntrackedLots(ctx, branchId),
    ]);
    const sections: DigestSections = { expired, out: page.out, low: page.low, expiring, untracked };
    if (!digestHasNews(sections)) return null;
    // Again at the claim: the switch, or another run for the same day, may have moved while the pages ran.
    if (!(await digestWanted(ctx, branchId, day))) return null;
    const { recipients, dropped } = staffEmailConfigured() ? await digestRecipients(ctx, branchId) : { recipients: [], dropped: 0 };
    if (dropped) console.warn(`Morning stock digest at branch ${branchId}: ${dropped} stock leads and buyers left out, past the ${recipients.length}-address limit`);
    if (!recipients.length && !staffLineConfigured()) {
      console.warn(`No stock lead or buyer with an email at branch ${branchId}, and no staff LINE; skipping the morning stock digest`);
      return null;
    }
    const digestId = await ctx.db.insert('stockDigests', {
      branchId, day, createdAt: Date.now(), status: 'queued', recipients, ...sections,
      requestVariantIds: page.request.map(item => item.variantId),
    });
    await ctx.scheduler.runAfter(0, internal.commerce.stockDigest.send, { digestId });
    return null;
  },
});

type QueuedDigest = Pick<Doc<'stockDigests'>, 'branchId' | 'day' | 'recipients' | 'requestVariantIds'> & DigestSections & { branchName: string };

/** A claimed digest that has not been sent, with its branch's name; null once sent or gone. */
export const queued = internalQuery({
  args: { digestId: v.id('stockDigests') },
  handler: async (ctx, { digestId }): Promise<QueuedDigest | null> => {
    const digest = await ctx.db.get(digestId);
    if (digest?.status !== 'queued') return null;
    const branch = await readBranch(ctx, digest.branchId);
    const recipients = await stillRecipients(ctx, digest.branchId, digest.recipients);
    const { branchId, day, requestVariantIds, expired, out, low, expiring, untracked } = digest;
    return { branchId, branchName: branch?.name ?? 'your branch', day, recipients, requestVariantIds, expired, out, low, expiring, untracked };
  },
});

/**
 * Sends a claimed digest once: one email to each of the branch's leads and buyers, with the purchasing link their
 * roles allow, and one message to the staff LINE unless its push quota is low. Whatever happens, the row ends `done`
 * or `failed` and is never sent again. During maintenance it tries again every MAINTENANCE_RETRY_MS; a morning report
 * still unsent when its Bangkok day is over is stale, and ends `failed` unsent.
 */
export const send = internalAction({
  args: { digestId: v.id('stockDigests') },
  returns: v.null(),
  handler: async (ctx, { digestId }) => {
    if (maintenancePaused()) {
      await ctx.scheduler.runAfter(MAINTENANCE_RETRY_MS, internal.commerce.stockDigest.send, { digestId });
      return null;
    }
    const digest: QueuedDigest | null = await ctx.runQuery(internal.commerce.stockDigest.queued, { digestId });
    if (!digest) return null;
    if (digest.day !== resortTodayIso(Date.now())) {
      console.warn(`Morning stock digest ${digestId} for ${digest.day} was still unsent when the day ended; not sending it`);
      await ctx.runMutation(internal.commerce.stockDigest.finish, { digestId, status: 'failed' });
      return null;
    }
    let email: StaffDelivery | undefined;
    let line: StaffDelivery | undefined;
    let finished = false;
    try {
      if (!staffLink('/')) console.warn('SITE_URL not configured, the morning stock digest will not include links');
      const content = renderStockDigest(digest, staffLink);
      const html = { request: content.html('request'), order: content.html('order'), none: content.html() };
      const messages = digest.recipients.map(({ email: to, act }) => ({ to, subject: content.subject, html: html[act ?? 'none'] }));
      email = messages.length
        ? await sendStaffEmail(await loadSettings(ctx), messages, 'morning stock digest email', `stock-digest/${digestId}`)
        : 'skipped';
      line = await pushStaffLine(content.line, 'morning stock digest LINE message', { spareQuota: true });
      await ctx.runMutation(internal.commerce.stockDigest.finish, { digestId, status: 'done', email, line });
      finished = true;
    } finally {
      if (!finished) {
        await ctx.runMutation(internal.commerce.stockDigest.finish, { digestId, status: 'failed', ...(email ? { email } : {}), ...(line ? { line } : {}) });
      }
    }
    return null;
  },
});

/** Ends a claimed digest: `done` once both channels were tried, `failed` when the send broke first. */
export const finish = internalMutation({
  args: {
    digestId: v.id('stockDigests'), status: v.union(v.literal('done'), v.literal('failed')),
    email: v.optional(delivery), line: v.optional(delivery),
  },
  returns: v.null(),
  handler: async (ctx, { digestId, status, email, line }) => {
    const digest = await ctx.db.get(digestId);
    if (digest?.status !== 'queued') return null;
    await ctx.db.patch(digestId, { status, ...(email ? { email } : {}), ...(line ? { line } : {}), sentAt: Date.now() });
    return null;
  },
});

/**
 * Who the digest email reaches at the branch, for the switch in Stock settings: how many stock leads and buyers, or
 * `emailConfigured: false` when this deployment can't send staff email at all.
 */
export const audience = staffQuery({
  capability: 'manageTeam', scope: 'selectedBranch',
  args: { branchId: v.id('branches') },
  returns: v.object({ emailConfigured: v.boolean(), count: v.number() }),
  handler: async (ctx, { branchId }) => {
    await requireBranchAccess(ctx, ctx.staff, branchId);
    if (!staffEmailConfigured()) return { emailConfigured: false, count: 0 };
    return { emailConfigured: true, count: (await digestRecipients(ctx, branchId)).recipients.length };
  },
});

/**
 * The message as it would go out now, for the switch in Stock settings: the staff LINE text by the renderer that sends
 * it, or null on a day with nothing to report. Asked only once somebody wants to see it.
 */
export const preview = staffQuery({
  capability: 'manageTeam', scope: 'selectedBranch',
  args: { branchId: v.id('branches') },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { branchId }) => {
    const branch = await requireBranchAccess(ctx, ctx.staff, branchId);
    // eslint-disable-next-line convex-queries/no-clock -- report: the message as it would read when the owner opened it
    const now = Date.now();
    const digest = await digestNow(ctx, branchId, now);
    return digestHasNews(digest) ? renderStockDigest({ ...digest, branchId, branchName: branch.name, day: resortTodayIso(now) }, staffLink).line : null;
  },
});

/** The owner's morning digest switch for one branch (absent = on), a save on the shared stock policy row. */
export const setMorningDigest = staffMutation({
  capability: 'manageTeam', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), enabled: v.boolean(), expectedRevision: v.number() },
  returns: v.number(),
  handler: async (ctx, { branchId, enabled, expectedRevision }) => {
    await requireBranchAccess(ctx, ctx.staff, branchId);
    const current = await readPolicyForSave(ctx, branchId, expectedRevision);
    const before = morningDigestOn(current);
    if (before === enabled) return expectedRevision;
    return await writeStockPolicy(ctx, {
      branchId, current, actor: ctx.staff, values: { morningDigest: enabled },
      history: { kind: 'morning_digest_changed', before: { morningDigest: before }, after: { morningDigest: enabled } },
    });
  },
});
