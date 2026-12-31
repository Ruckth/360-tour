import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { appendRecordHistory } from '../audit/model';
import { marketingMutation, marketingQuery } from '../auth/model';
import { flags } from '../lib/env';
import { addDays, isIsoDate } from '../shared/dates';
import { canReadMarketingPersonalData } from '../shared/marketingPrivacy';
import { refuse } from '../shared/refuse';
import {
  diffProgramme, getPath, pathKind, programmeProblems, programmeSettingsValidator, setPath, settingKeyOf, valueText,
  type ProgrammeSettings,
} from '../shared/referralProgram';
import { resortMidnight, resortTodayIso } from '../shared/time';
import {
  MAX_SCHEDULED, newestVersion, ownPaths, programmeAt, rebaseScheduled, replaceScheduledRows, restoreReplacedRows, shownChanges,
} from './private/programme';
import { syncProgrammeInvites } from './inviteCoupons';

/**
 * Affiliate programme settings (Marketing › Affiliates › Settings): read the version in
 * force, its history and scheduled changes; save the next version; undo a save within a minute; cancel
 * a scheduled change. Everything refuses while AFFILIATE_PROGRAMME_ENABLED is off.
 */

const UNDO_MS = 60_000;
/** Bounds the partner-type removal check. */
const PARTNER_SCAN = 1000;

function requireOn() {
  if (!flags.affiliateProgramme()) refuse('PROGRAMME_OFF', 'The affiliate programme is not switched on.');
}

type Access = { email: string; capabilities: { programme: boolean } };

/** Money and owner rows need the owner; sharing rows also allow a marketing manager (the builder checked `partners`). */
function requireEditor(access: Access, paths: string[]) {
  if (paths.some(path => pathKind(path) !== 'sharing') && !access.capabilities.programme)
    refuse('not_authorized', 'Only the owner can change money and programme rules.');
}

function status(row: Doc<'affiliateProgramVersions'>, now: number) {
  if (row.status === 'cancelled') return row.undone ? 'undone' as const : 'cancelled' as const;
  return row.effectiveAt > now ? 'scheduled' as const : 'active' as const;
}

/** A partner type with partners can't be removed; an own rate must name a real partner. */
async function assertPartnerReferences(ctx: MutationCtx, next: ProgrammeSettings, paths: string[]) {
  const removedTypes = paths.filter(path => settingKeyOf(path) === 'partners.types' && getPath(next, path) === undefined)
    .map(path => path.slice('partners.types.'.length));
  if (removedTypes.length) {
    const partners = await ctx.db.query('marketingAffiliates').take(PARTNER_SCAN + 1);
    if (partners.length > PARTNER_SCAN) refuse('refused', 'Too many partners to check this type; reassign them first.');
    const used = partners.find(partner => partner.status !== 'archived' && partner.partnerType && removedTypes.includes(partner.partnerType));
    if (used) refuse('TYPE_IN_USE', 'A partner type with partners can’t be removed. Move its partners to another type first.');
  }
  for (const path of paths) {
    if (settingKeyOf(path) !== 'partners.overrides') continue;
    const override = getPath(next, path) as ProgrammeSettings['partners']['overrides'][number] | undefined;
    if (override && !(await ctx.db.get(override.affiliateId))) refuse('NOT_FOUND', 'That partner no longer exists.');
  }
}

export const current = marketingQuery({
  permission: 'sales',
  args: {},
  handler: async ctx => {
    // eslint-disable-next-line convex-queries/no-clock -- money: the commission rules in force now, and those that start later
    const now = Date.now();
    const full = canReadMarketingPersonalData(ctx.marketing);
    const [inForce, newest, scheduled] = await Promise.all([
      programmeAt(ctx, now),
      newestVersion(ctx),
      ctx.db.query('affiliateProgramVersions')
        .withIndex('by_status_and_effectiveAt', q => q.eq('status', 'active').gt('effectiveAt', now))
        .take(MAX_SCHEDULED),
    ]);
    return {
      enabled: flags.affiliateProgramme(),
      /** Send back as `expectedVersion` when saving. */
      version: newest?.version ?? 0,
      /** Send back as `expectedInForce` when saving: the version `settings` is. */
      inForceVersion: inForce.version,
      settings: inForce.settings,
      effectiveFrom: inForce.effectiveFrom,
      defaultsInUse: inForce.defaults,
      scheduled: scheduled.map(row => ({
        version: row.version, effectiveFrom: row.effectiveFrom, effectiveAt: row.effectiveAt,
        reason: full ? row.reason ?? null : null,
        // Rows a later scheduled save took over no longer start with this version.
        changes: shownChanges(row.changes.filter(change => change.replacedBy === undefined)),
      })),
      /** Sharing rows (owner or manager). */
      canEdit: ctx.marketing.capabilities.partners,
      /** Money and owner rows. */
      canEditMoney: ctx.marketing.capabilities.programme,
    };
  },
});

export const history = marketingQuery({
  permission: 'sales',
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    // eslint-disable-next-line convex-queries/no-clock -- history: which version is in force as of when it was opened
    const now = Date.now();
    const full = canReadMarketingPersonalData(ctx.marketing);
    const page = await ctx.db.query('affiliateProgramVersions').withIndex('by_version').order('desc').paginate(args.paginationOpts);
    return {
      ...page,
      page: page.page.map(row => ({
        version: row.version,
        savedAt: row.savedAt,
        savedByEmail: full ? row.savedByEmail : 'Staff',
        reason: full ? row.reason ?? null : null,
        reasonHidden: !full && row.reason !== undefined,
        changes: shownChanges(row.changes),
        money: row.money,
        effectiveFrom: row.effectiveFrom,
        effectiveAt: row.effectiveAt,
        status: status(row, now),
      })),
    };
  },
});

/**
 * Saves the next settings document (the client sends the whole document; the Settings screen changes one
 * row at a time). Money rows need the owner, a reason and may start later; owner rows and sharing rows
 * apply now. Returns the new version number.
 *
 * The document is diffed against the version in force, so both tokens must still hold: `expectedVersion`
 * (the newest version saved) and `expectedInForce` (the version the document was edited from; a scheduled
 * version starting meanwhile changes it without a new save).
 *
 * `adoptDefaults` ("Save defaults"): while the defaults are in force (no version in force yet), the owner may
 * save them unchanged as a version of their own, with a reason, starting now. Once one is in force an
 * unchanged save is `NO_CHANGE` again.
 */
export const save = marketingMutation({
  permission: 'partners',
  args: {
    expectedVersion: v.number(),
    expectedInForce: v.number(),
    settings: programmeSettingsValidator,
    reason: v.optional(v.string()),
    effectiveFrom: v.optional(v.string()),
    adoptDefaults: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    requireOn();
    const access = ctx.marketing;
    const now = Date.now();
    const [newest, inForce] = await Promise.all([newestVersion(ctx), programmeAt(ctx, now)]);
    if ((newest?.version ?? 0) !== args.expectedVersion || inForce.version !== args.expectedInForce)
      refuse('STALE_PROGRAMME', 'These settings changed. Load the current settings and try again.');
    const problems = programmeProblems(args.settings);
    if (problems.length) refuse('INVALID_PROGRAMME', problems[0]!, { problems });
    const diff = diffProgramme(inForce.settings, args.settings);
    const adopting = !diff.changes.length && args.adoptDefaults === true && inForce.defaults;
    if (!diff.changes.length && !adopting) refuse('NO_CHANGE', 'Nothing changed.');
    const paths = diff.changes.map(change => change.path);
    requireEditor(access, paths);
    if (adopting && !access.capabilities.programme) refuse('not_authorized', 'Only the owner can save the defaults.');
    const reason = args.reason?.trim() || undefined;
    if (reason && reason.length > 500) refuse('INVALID_REASON', 'Give a reason of 1–500 characters.');
    if (diff.money && !reason) refuse('REASON_REQUIRED', 'Give a reason of 1–500 characters for a money change.');
    if (adopting && !reason) refuse('REASON_REQUIRED', 'Give a reason of 1–500 characters for saving the defaults.');
    const today = resortTodayIso(now);
    let effectiveAt = now;
    let effectiveFrom = today;
    if (args.effectiveFrom !== undefined && args.effectiveFrom !== today) {
      if (!isIsoDate(args.effectiveFrom) || args.effectiveFrom < today || args.effectiveFrom > addDays(today, 365))
        refuse('INVALID_START', 'Start today or on a date within the next year.');
      if (adopting || paths.some(path => pathKind(path) !== 'money')) refuse('INVALID_START', 'Only money rules can start on a later date.');
      effectiveAt = resortMidnight(args.effectiveFrom);
      effectiveFrom = args.effectiveFrom;
    }
    await assertPartnerReferences(ctx, args.settings, paths);
    const version = (newest?.version ?? 0) + 1;
    let settings = args.settings;
    let changes = diff.changes;
    if (effectiveAt > now) {
      // One pending start date per row: a new scheduled change replaces the earlier one for the same row only.
      await replaceScheduledRows(ctx, now, inForce.settings, paths, version);
      const base = (await programmeAt(ctx, effectiveAt)).settings;
      settings = paths.reduce((next, path) => setPath(next, path, getPath(args.settings, path)), base);
      changes = paths.map(path => ({ path, before: valueText(path, getPath(base, path)), after: valueText(path, getPath(args.settings, path)) }));
    }
    await ctx.db.insert('affiliateProgramVersions', {
      version, settings, effectiveAt, effectiveFrom, status: 'active', ...(reason ? { reason } : {}),
      changes, money: diff.money, savedAt: now, savedByEmail: access.email,
    });
    await rebaseScheduled(ctx, now);
    // Friend offers follow at once (new bookings only: redemptions keep their coupon version). A later start
    // date waits for the hourly sweep that activates due versions.
    if (effectiveAt <= now) await syncProgrammeInvites(ctx, access.email, now);
    await appendRecordHistory(ctx, {
      entityType: 'affiliateProgram', entityId: 'default', actor: access.email, kind: effectiveAt > now ? 'scheduled' : 'saved',
      effectiveAt, ...(reason ? { reason } : {}), before: { version: inForce.version }, after: { version, effectiveFrom, changes },
    });
    return { version };
  },
});

/** The 5-second Undo: cancels the caller's own newest save within a minute. Sales made meanwhile keep it. */
export const undo = marketingMutation({
  permission: 'partners',
  args: { version: v.number() },
  handler: async (ctx, args) => {
    requireOn();
    const access = ctx.marketing;
    const now = Date.now();
    const row = await ctx.db.query('affiliateProgramVersions').withIndex('by_version', q => q.eq('version', args.version)).unique();
    if (!row) refuse('NOT_FOUND', 'That change was not found.');
    if (row.savedByEmail !== access.email) refuse('not_authorized', 'Only the person who saved a change can undo it.');
    requireEditor(access, ownPaths(row));
    if (row.status !== 'active') refuse('UNDO_UNAVAILABLE', 'This change was already undone or cancelled.');
    if ((await newestVersion(ctx))?.version !== row.version) refuse('UNDO_UNAVAILABLE', 'A later change was saved. Change the setting back instead.');
    if (now - row.savedAt > UNDO_MS) refuse('UNDO_UNAVAILABLE', 'Undo is only available for a minute after saving. Change the setting back instead.');
    await ctx.db.patch(row._id, { status: 'cancelled', undone: true });
    // Scheduled rows this save took over come back.
    await restoreReplacedRows(ctx, now, row.version);
    await rebaseScheduled(ctx, now);
    await syncProgrammeInvites(ctx, access.email, now);
    await appendRecordHistory(ctx, {
      entityType: 'affiliateProgram', entityId: 'default', actor: access.email, kind: 'undone', after: { version: row.version },
    });
    return null;
  },
});

/** Cancels a money change that hasn't started yet; later scheduled changes get the previous values back. */
export const cancelScheduled = marketingMutation({
  permission: 'programme',
  args: { version: v.number() },
  handler: async (ctx, args) => {
    requireOn();
    const now = Date.now();
    const row = await ctx.db.query('affiliateProgramVersions').withIndex('by_version', q => q.eq('version', args.version)).unique();
    if (!row || row.status !== 'active' || row.effectiveAt <= now) refuse('NOT_SCHEDULED', 'Only a change that hasn’t started yet can be cancelled.');
    await ctx.db.patch(row._id, { status: 'cancelled' });
    await rebaseScheduled(ctx, now);
    await appendRecordHistory(ctx, {
      entityType: 'affiliateProgram', entityId: 'default', actor: ctx.marketing.email, kind: 'cancelled', after: { version: row.version, effectiveFrom: row.effectiveFrom },
    });
    return null;
  },
});
