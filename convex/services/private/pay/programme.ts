import type { Doc } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { refuse } from '../../../shared/refuse';
import { sameValue } from '../../../shared/referralProgram';
import { PAY_DEFAULTS, changedPaths, getPath, setPath, valueText, type PayProgramme } from '../../../shared/staffPay/programme';

/**
 * Pay programme versions, the same mechanics as the affiliate programme (marketing/private/programme.ts). Each row
 * is the whole programme as it applies from its `effectiveAt`. Rows are immutable once effective; a row still in the
 * future is “scheduled” and is rebased when an earlier-starting save changes paths it doesn't change itself.
 */

export type PayProgrammeInForce = {
  /** 0 = PAY_DEFAULTS (“defaults in use”). */
  version: number;
  programme: PayProgramme;
  effectiveAt: number | null;
  effectiveFrom: string | null;
  defaults: boolean;
};

const DEFAULTS_IN_FORCE: PayProgrammeInForce = { version: 0, programme: PAY_DEFAULTS, effectiveAt: null, effectiveFrom: null, defaults: true };

const inForce = (row: Doc<'payProgrammeVersions'>): PayProgrammeInForce =>
  ({ version: row.version, programme: row.programme, effectiveAt: row.effectiveAt, effectiveFrom: row.effectiveFrom, defaults: false });

/** The newest active version in force at `at` (latest start, then the later save), else the defaults as version 0. */
export async function payProgrammeAt(ctx: QueryCtx, at: number): Promise<PayProgrammeInForce> {
  const row = await ctx.db.query('payProgrammeVersions')
    .withIndex('by_status_and_effectiveAt', q => q.eq('status', 'active').lte('effectiveAt', at))
    .order('desc')
    .first();
  return row ? inForce(row) : DEFAULTS_IN_FORCE;
}

/** A version by number, for rates frozen on a commission entry. Cancelled (undone) versions stay readable; 0 is the defaults. */
export async function payProgrammeVersion(ctx: QueryCtx, version: number): Promise<PayProgrammeInForce | null> {
  if (version === 0) return DEFAULTS_IN_FORCE;
  const row = await ctx.db.query('payProgrammeVersions').withIndex('by_version', q => q.eq('version', version)).unique();
  return row ? inForce(row) : null;
}

/** The highest version number saved, whatever its status: the concurrency token. */
export async function newestPayVersion(ctx: QueryCtx) {
  return ctx.db.query('payProgrammeVersions').withIndex('by_version').order('desc').first();
}

/** More pending start dates than this is refused, so a rebase stays one bounded transaction. */
const MAX_SCHEDULED = 50;

/** Active versions that start after `now`, in the order they will apply. */
export async function scheduledPayVersions(ctx: QueryCtx, now: number): Promise<Doc<'payProgrammeVersions'>[]> {
  const rows = await ctx.db.query('payProgrammeVersions')
    .withIndex('by_status_and_effectiveAt', q => q.eq('status', 'active').gt('effectiveAt', now))
    .take(MAX_SCHEDULED + 1);
  if (rows.length > MAX_SCHEDULED) refuse('TOO_MANY_SCHEDULED', `At most ${MAX_SCHEDULED} changes can wait for a start date. Cancel some first.`);
  return rows.sort((a, b) => a.effectiveAt - b.effectiveAt || a.version - b.version);
}

type VersionChange = Doc<'payProgrammeVersions'>['changes'][number];

/** A change row the version makes itself: not carried from an earlier-starting save, not taken over by a later scheduled one. */
const isOwn = (change: VersionChange) => change.from === undefined && change.replacedBy === undefined;

/** The paths a version changes itself. */
export const ownPaths = (row: Pick<Doc<'payProgrammeVersions'>, 'changes'>) => row.changes.filter(isOwn).map(change => change.path);

/** Change rows as readers see them (the value kept for Undo stays internal). */
export const shownChanges = (changes: readonly VersionChange[]) =>
  changes.map(change => ({
    path: change.path, before: change.before, after: change.after,
    ...(change.from !== undefined ? { from: change.from } : {}),
    ...(change.replacedBy !== undefined ? { replacedBy: change.replacedBy } : {}),
  }));

/**
 * A new scheduled save takes over `paths` (one pending start date per row). Each earlier scheduled version drops its
 * own rows for those paths, which keep `replacedBy` and their value for Undo; the dropped paths go back to the value
 * before that version. A version with no own rows left is cancelled.
 */
export async function replaceScheduledRows(ctx: MutationCtx, scheduled: readonly Doc<'payProgrammeVersions'>[], current: PayProgramme, paths: readonly string[], version: number) {
  let previous = current;
  for (const row of scheduled) {
    const own = ownPaths(row);
    const dropped = own.filter(path => paths.includes(path));
    if (!dropped.length) {
      previous = row.programme;
      continue;
    }
    const changes = row.changes.map(change => isOwn(change) && dropped.includes(change.path)
      ? { ...change, replacedBy: version, replacedValue: JSON.stringify({ value: getPath(row.programme, change.path) }) }
      : change);
    if (dropped.length === own.length) {
      await ctx.db.patch(row._id, { status: 'cancelled', replacedBy: version, changes });
      continue;
    }
    const before = previous;
    const programme = dropped.reduce((next, path) => setPath(next, path, getPath(before, path)), row.programme);
    await ctx.db.patch(row._id, { replacedBy: version, changes, programme });
    previous = programme;
  }
}

/** Undo of a scheduled save: the rows it took over from earlier scheduled versions that haven't started come back. */
export async function restoreReplacedRows(ctx: MutationCtx, now: number, version: number) {
  const rows = await ctx.db.query('payProgrammeVersions').withIndex('by_replacedBy', q => q.eq('replacedBy', version)).take(MAX_SCHEDULED + 1);
  for (const row of rows) {
    if (row.effectiveAt <= now) continue;
    let programme = row.programme;
    const changes = row.changes.map(change => {
      if (change.replacedBy !== version) return change;
      if (change.replacedValue !== undefined) programme = setPath(programme, change.path, (JSON.parse(change.replacedValue) as { value?: unknown }).value);
      return { path: change.path, before: change.before, after: change.after };
    });
    await ctx.db.patch(row._id, { status: 'active', replacedBy: undefined, programme, changes });
  }
}

/**
 * Re-derives every scheduled version from the version in force now: each keeps its own paths and takes everything
 * else from the version before it. A path whose value now comes from elsewhere is a `from` row naming the active
 * version that supplies it; a carried row whose value is back where it started is dropped.
 */
export async function rebaseScheduled(ctx: MutationCtx, now: number) {
  const current = await payProgrammeAt(ctx, now);
  let previous = current.programme;
  /** The version whose own change supplies each path so far; otherwise the version in force. */
  const source = new Map<string, number>();
  for (const row of await scheduledPayVersions(ctx, now)) {
    const own = ownPaths(row);
    let programme = previous;
    for (const path of own) programme = setPath(programme, path, getPath(row.programme, path));
    const kept: VersionChange[] = row.changes.filter(change => change.from === undefined)
      .map(change => (isOwn(change) ? { path: change.path, before: valueText(change.path, getPath(previous, change.path)), after: change.after } : change));
    const carriedBefore = new Map(row.changes.filter(change => change.from !== undefined).map(change => [change.path, change.before]));
    const carried: VersionChange[] = [];
    for (const path of new Set([...carriedBefore.keys(), ...changedPaths(row.programme, programme)])) {
      if (own.includes(path)) continue;
      const before = carriedBefore.get(path) ?? valueText(path, getPath(row.programme, path));
      const after = valueText(path, getPath(programme, path));
      if (before !== after) carried.push({ path, before, after, from: source.get(path) ?? current.version });
    }
    const changes = [...kept, ...carried];
    if (!sameValue(programme, row.programme) || !sameValue(changes, row.changes)) await ctx.db.patch(row._id, { programme, changes });
    for (const path of own) source.set(path, row.version);
    previous = programme;
  }
}
