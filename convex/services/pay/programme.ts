import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { staffMutation, staffQuery } from '../../auth/model';
import { flags } from '../../lib/env';
import { addDays, isIsoDate } from '../../shared/dates';
import { refuse } from '../../shared/refuse';
import { firstOfNextMonth } from '../../shared/staffPay/plans';
import {
  SYSTEM_GROUP_ID, diffPay, getPath, payProblems, payProgrammeValidator, saveKind, setPath, type PayProgramme,
} from '../../shared/staffPay/programme';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import { requirePayOn } from '../private/pay/access';
import { planUsage, plansNaming } from '../private/pay/plans';
import {
  newestPayVersion, ownPaths, payProgrammeAt, rebaseScheduled, replaceScheduledRows, restoreReplacedRows,
  scheduledPayVersions, shownChanges,
} from '../private/pay/programme';

/**
 * Staff pay programme (Staff › Pay › Levels, Commission groups, Level-up rules): read the version in force, its
 * history and scheduled changes; save the next version; undo a save within a minute; cancel a scheduled change.
 * Owner only (`manageTeam`). Every write refuses while STAFF_PAY_ENABLED is off; reads return nothing.
 */

const UNDO_MS = 60_000;

function status(row: Doc<'payProgrammeVersions'>, now: number) {
  if (row.status === 'cancelled') return row.undone ? 'undone' as const : 'cancelled' as const;
  return row.effectiveAt > now ? 'scheduled' as const : 'active' as const;
}

/**
 * A removed level or group must be named by nobody's plan, archived people included, today or in a row waiting to
 * start (levels and rules naming it are payProblems). Nothing removed may have a change waiting for its start date,
 * and no level may move to a removed group later.
 */
async function assertRemovals(ctx: MutationCtx, before: PayProgramme, after: PayProgramme, now: number) {
  const gone = (list: { id: string }[], next: { id: string }[]) => list.filter(item => !next.some(other => other.id === item.id)).map(item => item.id);
  const levels = gone(before.levels, after.levels);
  const groups = gone(before.groups, after.groups);
  const challenges = gone(before.challenges, after.challenges);
  const today = resortTodayIso(now);
  if (levels.length && await plansNaming(ctx, today, 'level', levels))
    refuse('LEVEL_IN_USE', 'Someone is on this level, or will be. Move them to another level first.');
  if (groups.length && await plansNaming(ctx, today, 'group', groups))
    refuse('GROUP_IN_USE', 'Someone earns in this group, or will. Move them to another group first.');
  const prefixes = [...levels.map(id => `levels.${id}.`), ...groups.map(id => `groups.${id}.`), ...challenges.map(id => `challenges.${id}.`)];
  if (!prefixes.length) return;
  for (const row of await scheduledPayVersions(ctx, now)) {
    if (ownPaths(row).some(path => prefixes.some(prefix => path.startsWith(prefix))) || row.programme.levels.some(level => groups.includes(level.groupId)))
      refuse('CHANGE_SCHEDULED', 'A change waiting for its start date uses this. Cancel that change first.');
  }
}

export const current = staffQuery({
  capability: 'manageTeam',
  args: {},
  handler: async ctx => {
    if (!flags.staffPay()) return { enabled: false as const };
    // eslint-disable-next-line convex-queries/no-clock -- pay: the rules in force now, and those that start later
    const now = Date.now();
    const [inForce, newest, scheduled] = await Promise.all([
      payProgrammeAt(ctx, now),
      newestPayVersion(ctx),
      scheduledPayVersions(ctx, now),
    ]);
    const usage = await planUsage(ctx, resortTodayIso(now), inForce.programme);
    return {
      enabled: true as const,
      /** Send back as `expectedVersion` when saving. */
      version: newest?.version ?? 0,
      /** Send back as `expectedInForce` when saving: the version `programme` is. */
      inForceVersion: inForce.version,
      programme: inForce.programme,
      effectiveFrom: inForce.effectiveFrom,
      defaultsInUse: inForce.defaults,
      /** Send the version numbers in this order as `expectedScheduled` when saving. */
      scheduled: scheduled.map(row => ({
        version: row.version, effectiveFrom: row.effectiveFrom, effectiveAt: row.effectiveAt, reason: row.reason ?? null,
        // Rows a later scheduled save took over no longer start with this version.
        changes: shownChanges(row.changes.filter(change => change.replacedBy === undefined)),
      })),
      /** Active people on each level and earning in each group today (followers count in their level's group). */
      usage,
    };
  },
});

/** The override follows the package across versions. Expose only its stable ID and label. */
export const packageOptions = staffQuery({
  capability: 'manageTeam',
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    if (!flags.staffPay()) return { page: [], isDone: true, continueCursor: '' };
    const result = await ctx.db.query('packages')
      .withIndex('by_status_and_sort', q => q.eq('status', 'active'))
      .paginate({ ...paginationOpts, numItems: Math.min(50, paginationOpts.numItems) });
    return { ...result, page: result.page.map(({ _id, name }) => ({ _id, name })) };
  },
});

/** Company-wide active products for commission-group overrides (owner only, independent of branch stock grants). */
export const productOptions = staffQuery({
  capability: 'manageTeam',
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    if (!flags.staffPay()) return { page: [], isDone: true, continueCursor: '' };
    const result = await ctx.db.query('products')
      .withIndex('by_status_and_sort', q => q.eq('status', 'active'))
      .paginate({ ...paginationOpts, numItems: Math.min(50, paginationOpts.numItems) });
    const categoryNames = new Map<string, string>();
    const page = [];
    for (const product of result.page) {
      let categoryName = categoryNames.get(product.categoryId);
      if (categoryName === undefined) {
        categoryName = (await ctx.db.get(product.categoryId))?.name ?? '';
        categoryNames.set(product.categoryId, categoryName);
      }
      page.push({ _id: product._id, name: product.name, ...(categoryName ? { categoryName } : {}) });
    }
    return { ...result, page };
  },
});

/** Company-wide product categories for commission-group overrides (owner only). */
export const productCategoryOptions = staffQuery({
  capability: 'manageTeam',
  args: {},
  handler: async ctx => {
    if (!flags.staffPay()) return [];
    const rows = await ctx.db.query('productCategories').withIndex('by_name').take(200);
    return rows.map(({ _id, name }) => ({ _id, name }));
  },
});

export const history = staffQuery({
  capability: 'manageTeam',
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    if (!flags.staffPay()) return { page: [], isDone: true, continueCursor: '' };
    // eslint-disable-next-line convex-queries/no-clock -- history: which version is in force as of when it was opened
    const now = Date.now();
    const page = await ctx.db.query('payProgrammeVersions').withIndex('by_version').order('desc').paginate(args.paginationOpts);
    return {
      ...page,
      page: page.page.map(row => ({
        version: row.version, savedAt: row.savedAt, savedByEmail: row.savedByEmail, reason: row.reason ?? null,
        changes: shownChanges(row.changes), money: row.money, effectiveFrom: row.effectiveFrom, effectiveAt: row.effectiveAt,
        status: status(row, now),
      })),
    };
  },
});

/**
 * Saves the next programme (the client sends the whole document). Money changes (commission rates and overrides,
 * a level's commission group, challenge bonuses) need a reason and start on the 1st of next month unless
 * `effectiveFrom` says otherwise (today to a year ahead); adding or removing a group or challenge with its rates or
 * bonus applies today, in a save of its own. Everything else applies now, with no reason or start date. Money and
 * other changes are saved separately (see shared/staffPay/programme saveKind).
 *
 * Check the newest save, the version edited and the scheduled versions in start order. Cancelling or undoing
 * a future save changes the schedule without changing either version number. Returns the new version number.
 */
export const save = staffMutation({
  capability: 'manageTeam',
  args: {
    expectedVersion: v.number(),
    expectedInForce: v.number(),
    expectedScheduled: v.array(v.number()),
    programme: payProgrammeValidator,
    reason: v.optional(v.string()),
    effectiveFrom: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requirePayOn();
    const actor = ctx.staff.email;
    const now = Date.now();
    const [newest, inForce, scheduled] = await Promise.all([
      newestPayVersion(ctx), payProgrammeAt(ctx, now), scheduledPayVersions(ctx, now),
    ]);
    if ((newest?.version ?? 0) !== args.expectedVersion || inForce.version !== args.expectedInForce ||
        scheduled.length !== args.expectedScheduled.length || scheduled.some((row, i) => row.version !== args.expectedScheduled[i]))
      refuse('STALE_PAY_PROGRAMME', 'These pay settings changed. Load the current settings and try again.');
    const problems = payProblems(args.programme);
    if (problems.length) refuse('INVALID_PAY_PROGRAMME', problems[0]!, { problems });
    const diff = diffPay(inForce.programme, args.programme);
    if (!diff.changes.length) refuse('NO_CHANGE', 'Nothing changed.');
    const paths = diff.changes.map(change => change.path);
    if (paths.includes(`groups.${SYSTEM_GROUP_ID}`)) refuse('SYSTEM_GROUP', 'The “No commission” group can’t be renamed or removed.');
    const how = saveKind(inForce.programme, args.programme, paths);
    if (how.kind === 'mixed') refuse('MIXED_PAY_CHANGE', how.message);
    const reason = args.reason?.trim() || undefined;
    if (reason && reason.length > 500) refuse('INVALID_REASON', 'Give a reason of 1–500 characters.');
    const today = resortTodayIso(now);
    let effectiveFrom = today;
    if (how.kind === 'instant') {
      if (args.effectiveFrom !== undefined) refuse('INVALID_START', 'Only rates, bonuses and level groups can start on a later date.');
    } else {
      if (!reason) refuse('REASON_REQUIRED', 'Give a reason of 1–500 characters for a change to rates, bonuses or level groups.');
      effectiveFrom = args.effectiveFrom ?? (how.structural ? today : firstOfNextMonth(today));
      if (!isIsoDate(effectiveFrom) || effectiveFrom < today || effectiveFrom > addDays(today, 365))
        refuse('INVALID_START', 'Start today or on a date within the next year.');
      if (how.structural && effectiveFrom !== today) refuse('INVALID_START', 'Adding or removing a group or challenge applies today.');
    }
    const effectiveAt = effectiveFrom === today ? now : resortMidnight(effectiveFrom);
    await assertRemovals(ctx, inForce.programme, args.programme, now);
    const version = (newest?.version ?? 0) + 1;
    let programme = args.programme;
    // Each edited path replaces all pending changes to it. Its previous value is the one in force
    // today, even if an intervening version still carries a replaced value until the rebase.
    const changes = diff.changes;
    if (effectiveAt > now) {
      // One pending start date per row: a new scheduled change replaces the earlier one for the same row only.
      await replaceScheduledRows(ctx, scheduled, inForce.programme, paths, version);
      const base = (await payProgrammeAt(ctx, effectiveAt)).programme;
      programme = paths.reduce((next, path) => setPath(next, path, getPath(args.programme, path)), base);
    }
    await ctx.db.insert('payProgrammeVersions', {
      version, programme, effectiveAt, effectiveFrom, status: 'active', ...(reason ? { reason } : {}),
      changes, money: diff.money, savedAt: now, savedByEmail: actor,
    });
    await rebaseScheduled(ctx, now);
    await appendRecordHistory(ctx, {
      entityType: 'staffPayProgramme', entityId: 'default', actor, kind: effectiveAt > now ? 'scheduled' : 'saved',
      effectiveAt, ...(reason ? { reason } : {}), before: { version: inForce.version }, after: { version, effectiveFrom, changes },
    });
    return { version };
  },
});

/** The 5-second Undo: cancels the caller's own newest save within a minute. */
export const undo = staffMutation({
  capability: 'manageTeam',
  args: { version: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    const actor = ctx.staff.email;
    const now = Date.now();
    const row = await ctx.db.query('payProgrammeVersions').withIndex('by_version', q => q.eq('version', args.version)).unique();
    if (!row) refuse('NOT_FOUND', 'That change was not found.');
    if (row.savedByEmail !== actor) refuse('not_authorized', 'Only the person who saved a change can undo it.');
    if (row.status !== 'active') refuse('UNDO_UNAVAILABLE', 'This change was already undone or cancelled.');
    if ((await newestPayVersion(ctx))?.version !== row.version) refuse('UNDO_UNAVAILABLE', 'A later change was saved. Change the setting back instead.');
    if (now - row.savedAt > UNDO_MS) refuse('UNDO_UNAVAILABLE', 'Undo is only available for a minute after saving. Change the setting back instead.');
    const inForce = await payProgrammeAt(ctx, now);
    if (row.effectiveAt <= now && inForce.version !== row.version)
      refuse('UNDO_UNAVAILABLE', 'Another version has started. Change the setting back instead.');
    const before = inForce.programme;
    await ctx.db.patch(row._id, { status: 'cancelled', undone: true });
    // Scheduled rows this save took over come back.
    await restoreReplacedRows(ctx, now, row.version);
    await rebaseScheduled(ctx, now);
    // Undoing an added level or group someone was put on since is refused like removing it.
    await assertRemovals(ctx, before, (await payProgrammeAt(ctx, now)).programme, now);
    await appendRecordHistory(ctx, {
      entityType: 'staffPayProgramme', entityId: 'default', actor, kind: 'undone', after: { version: row.version },
    });
    return null;
  },
});

/** Cancels a money change that hasn't started yet; later scheduled changes get the previous values back. */
export const cancelScheduled = staffMutation({
  capability: 'manageTeam',
  args: { version: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    const now = Date.now();
    const row = await ctx.db.query('payProgrammeVersions').withIndex('by_version', q => q.eq('version', args.version)).unique();
    if (!row || row.status !== 'active' || row.effectiveAt <= now) refuse('NOT_SCHEDULED', 'Only a change that hasn’t started yet can be cancelled.');
    // An explicit cancellation must survive Undo of a save that took over only some paths.
    await ctx.db.patch(row._id, { status: 'cancelled', replacedBy: undefined });
    await rebaseScheduled(ctx, now);
    await appendRecordHistory(ctx, {
      entityType: 'staffPayProgramme', entityId: 'default', actor: ctx.staff.email, kind: 'cancelled',
      after: { version: row.version, effectiveFrom: row.effectiveFrom },
    });
    return null;
  },
});
