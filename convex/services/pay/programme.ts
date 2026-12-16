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
  SYSTEM_GROUP_ID, diffPay, getPath, payProblems, payProgrammeValidator, saveKind, setPath, valueText, type PayProgramme,
} from '../../shared/staffPay/programme';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import { requirePayOn } from '../private/pay/access';
import { planReferences } from '../private/pay/plans';
import {
  MAX_SCHEDULED, newestPayVersion, ownPaths, payProgrammeAt, rebaseScheduled, replaceScheduledRows, restoreReplacedRows,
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
 * A removed level or group must be in use by nobody: no plan names it today or in a row waiting to start (levels,
 * groups and rules naming it are payProblems). A removed group or challenge must have no change waiting for its start date.
 */
async function assertRemovals(ctx: MutationCtx, before: PayProgramme, after: PayProgramme, now: number) {
  const gone = (list: { id: string }[], next: { id: string }[]) => list.filter(item => !next.some(other => other.id === item.id)).map(item => item.id);
  const levels = gone(before.levels, after.levels);
  const groups = gone(before.groups, after.groups);
  const prefixes = [...groups.map(id => `groups.${id}.`), ...gone(before.challenges, after.challenges).map(id => `challenges.${id}.`)];
  if (levels.length || groups.length) {
    const { referenced } = await planReferences(ctx, resortTodayIso(now), before);
    if (levels.some(id => referenced.levels.has(id)))
      refuse('LEVEL_IN_USE', 'Someone is on this level, or will be. Move them to another level first.');
    if (groups.some(id => referenced.groups.has(id)))
      refuse('GROUP_IN_USE', 'Someone earns in this group, or will. Move them to another group first.');
  }
  if (!prefixes.length) return;
  for (const row of await scheduledPayVersions(ctx, now)) {
    if (ownPaths(row).some(path => prefixes.some(prefix => path.startsWith(prefix))))
      refuse('CHANGE_SCHEDULED', 'This has a change waiting for its start date. Cancel that change first.');
  }
}

export const current = staffQuery({
  capability: 'manageTeam',
  args: {},
  handler: async ctx => {
    if (!flags.staffPay()) return { enabled: false as const };
    const now = Date.now();
    const [inForce, newest, scheduled] = await Promise.all([
      payProgrammeAt(ctx, now),
      newestPayVersion(ctx),
      ctx.db.query('payProgrammeVersions')
        .withIndex('by_status_and_effectiveAt', q => q.eq('status', 'active').gt('effectiveAt', now))
        .take(MAX_SCHEDULED),
    ]);
    const { usage } = await planReferences(ctx, resortTodayIso(now), inForce.programme);
    return {
      enabled: true as const,
      /** Send back as `expectedVersion` when saving. */
      version: newest?.version ?? 0,
      /** Send back as `expectedInForce` when saving: the version `programme` is. */
      inForceVersion: inForce.version,
      programme: inForce.programme,
      effectiveFrom: inForce.effectiveFrom,
      defaultsInUse: inForce.defaults,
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

export const history = staffQuery({
  capability: 'manageTeam',
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    if (!flags.staffPay()) return { page: [], isDone: true, continueCursor: '' };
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
 * Saves the next programme (the client sends the whole document). Rate and bonus changes (money) need a reason
 * and start on the 1st of next month unless `effectiveFrom` says otherwise (today to a year ahead); adding or
 * removing a group or challenge with its rates or bonus applies today. Everything else applies now, with no
 * reason or start date. Money and other changes are saved separately.
 *
 * Both tokens must still hold: `expectedVersion` (the newest version saved) and `expectedInForce` (the version
 * the document was edited from). Returns the new version number.
 */
export const save = staffMutation({
  capability: 'manageTeam',
  args: {
    expectedVersion: v.number(),
    expectedInForce: v.number(),
    programme: payProgrammeValidator,
    reason: v.optional(v.string()),
    effectiveFrom: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requirePayOn();
    const actor = ctx.staff.email;
    const now = Date.now();
    const [newest, inForce] = await Promise.all([newestPayVersion(ctx), payProgrammeAt(ctx, now)]);
    if ((newest?.version ?? 0) !== args.expectedVersion || inForce.version !== args.expectedInForce)
      refuse('STALE_PAY_PROGRAMME', 'These pay settings changed. Load the current settings and try again.');
    const problems = payProblems(args.programme);
    if (problems.length) refuse('INVALID_PAY_PROGRAMME', problems[0]!, { problems });
    const diff = diffPay(inForce.programme, args.programme);
    if (!diff.changes.length) refuse('NO_CHANGE', 'Nothing changed.');
    const paths = diff.changes.map(change => change.path);
    if (paths.includes(`groups.${SYSTEM_GROUP_ID}`)) refuse('SYSTEM_GROUP', 'The “No commission” group can’t be renamed or removed.');
    const { kind, structural } = saveKind(inForce.programme, args.programme, paths);
    if (kind === 'mixed') refuse('MIXED_PAY_CHANGE', 'Save rates separately: rate and bonus changes need a reason and a start date.');
    const reason = args.reason?.trim() || undefined;
    if (reason && reason.length > 500) refuse('INVALID_REASON', 'Give a reason of 1–500 characters.');
    const today = resortTodayIso(now);
    let effectiveFrom = today;
    if (kind === 'instant') {
      if (args.effectiveFrom !== undefined) refuse('INVALID_START', 'Only rate and bonus changes can start on a later date.');
    } else {
      if (!reason) refuse('REASON_REQUIRED', 'Give a reason of 1–500 characters for a rate or bonus change.');
      effectiveFrom = args.effectiveFrom ?? (structural ? today : firstOfNextMonth(today));
      if (!isIsoDate(effectiveFrom) || effectiveFrom < today || effectiveFrom > addDays(today, 365))
        refuse('INVALID_START', 'Start today or on a date within the next year.');
      if (structural && effectiveFrom !== today) refuse('INVALID_START', 'Adding or removing a group or challenge applies today.');
    }
    const effectiveAt = effectiveFrom === today ? now : resortMidnight(effectiveFrom);
    await assertRemovals(ctx, inForce.programme, args.programme, now);
    const version = (newest?.version ?? 0) + 1;
    let programme = args.programme;
    let changes = diff.changes;
    if (effectiveAt > now) {
      // One pending start date per row: a new scheduled change replaces the earlier one for the same row only.
      await replaceScheduledRows(ctx, now, inForce.programme, paths, version);
      const base = (await payProgrammeAt(ctx, effectiveAt)).programme;
      programme = paths.reduce((next, path) => setPath(next, path, getPath(args.programme, path)), base);
      changes = paths.map(path => ({ path, before: valueText(path, getPath(base, path)), after: valueText(path, getPath(args.programme, path)) }));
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
    const before = (await payProgrammeAt(ctx, now)).programme;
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

/** Cancels a rate or bonus change that hasn't started yet; later scheduled changes get the previous values back. */
export const cancelScheduled = staffMutation({
  capability: 'manageTeam',
  args: { version: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    const now = Date.now();
    const row = await ctx.db.query('payProgrammeVersions').withIndex('by_version', q => q.eq('version', args.version)).unique();
    if (!row || row.status !== 'active' || row.effectiveAt <= now) refuse('NOT_SCHEDULED', 'Only a change that hasn’t started yet can be cancelled.');
    await ctx.db.patch(row._id, { status: 'cancelled' });
    await rebaseScheduled(ctx, now);
    await appendRecordHistory(ctx, {
      entityType: 'staffPayProgramme', entityId: 'default', actor: ctx.staff.email, kind: 'cancelled',
      after: { version: row.version, effectiveFrom: row.effectiveFrom },
    });
    return null;
  },
});
