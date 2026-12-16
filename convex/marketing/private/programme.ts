import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { refuse } from '../../shared/refuse';
import {
  PROGRAMME_DEFAULTS, changedPaths, getPath, sameValue, setPath, valueText, type ProgrammeSettings,
} from '../../shared/referralProgram';

/**
 * Affiliate programme versions. Each row is the whole settings document as it applies from
 * its `effectiveAt`. Rows are immutable once effective; a row still in the future is “scheduled” and is
 * rebased when an earlier-starting save changes paths it doesn't change itself.
 */

export type ProgrammeInForce = {
  /** 0 = PROGRAMME_DEFAULTS (“defaults in use”). */
  version: number;
  settings: ProgrammeSettings;
  effectiveAt: number | null;
  effectiveFrom: string | null;
  defaults: boolean;
};

const DEFAULTS_IN_FORCE: ProgrammeInForce = { version: 0, settings: PROGRAMME_DEFAULTS, effectiveAt: null, effectiveFrom: null, defaults: true };

/** The newest active version in force at `at` (latest start, then the later save), else the defaults as version 0. */
export async function programmeAt(ctx: QueryCtx, at: number): Promise<ProgrammeInForce> {
  const row = await ctx.db.query('affiliateProgramVersions')
    .withIndex('by_status_and_effectiveAt', q => q.eq('status', 'active').lte('effectiveAt', at))
    .order('desc')
    .first();
  if (!row) return DEFAULTS_IN_FORCE;
  return { version: row.version, settings: row.settings, effectiveAt: row.effectiveAt, effectiveFrom: row.effectiveFrom, defaults: false };
}

/** The settings a sale froze. Cancelled (undone) versions stay readable by number; 0 is the defaults. */
export async function programmeVersion(ctx: QueryCtx, version: number): Promise<ProgrammeSettings | null> {
  if (version === 0) return PROGRAMME_DEFAULTS;
  const row = await ctx.db.query('affiliateProgramVersions').withIndex('by_version', q => q.eq('version', version)).unique();
  return row?.settings ?? null;
}

/** The highest version number saved, whatever its status: the concurrency token. */
export async function newestVersion(ctx: QueryCtx) {
  return ctx.db.query('affiliateProgramVersions').withIndex('by_version').order('desc').first();
}

/** More pending start dates than this is refused, so a rebase stays one bounded transaction. */
export const MAX_SCHEDULED = 50;

/** Active versions that start after `now`, in the order they will apply. */
export async function scheduledVersions(ctx: QueryCtx, now: number): Promise<Doc<'affiliateProgramVersions'>[]> {
  const rows = await ctx.db.query('affiliateProgramVersions')
    .withIndex('by_status_and_effectiveAt', q => q.eq('status', 'active').gt('effectiveAt', now))
    .take(MAX_SCHEDULED + 1);
  if (rows.length > MAX_SCHEDULED) refuse('TOO_MANY_SCHEDULED', `At most ${MAX_SCHEDULED} changes can wait for a start date. Cancel some first.`);
  return rows.sort((a, b) => a.effectiveAt - b.effectiveAt || a.version - b.version);
}

type VersionChange = Doc<'affiliateProgramVersions'>['changes'][number];

/** A change row the version makes itself: not carried from an earlier-starting save, not taken over by a later scheduled one. */
const isOwn = (change: VersionChange) => change.from === undefined && change.replacedBy === undefined;

/** The paths a version changes itself. */
export const ownPaths = (row: Pick<Doc<'affiliateProgramVersions'>, 'changes'>) => row.changes.filter(isOwn).map(change => change.path);

/** Change rows as readers see them (the value kept for Undo stays internal). */
export const shownChanges = (changes: readonly VersionChange[]) =>
  changes.map(change => ({
    path: change.path, before: change.before, after: change.after,
    ...(change.from !== undefined ? { from: change.from } : {}),
    ...(change.replacedBy !== undefined ? { replacedBy: change.replacedBy } : {}),
  }));

/**
 * A new scheduled save takes over `paths` (one pending start date per row). Each earlier scheduled
 * version drops its own rows for those paths, which keep `replacedBy` and their value for Undo; the
 * dropped paths go back to the value before that version. A version with no own rows left is cancelled.
 */
export async function replaceScheduledRows(ctx: MutationCtx, now: number, inForce: ProgrammeSettings, paths: readonly string[], version: number) {
  let previous = inForce;
  for (const row of await scheduledVersions(ctx, now)) {
    const own = ownPaths(row);
    const dropped = own.filter(path => paths.includes(path));
    if (!dropped.length) {
      previous = row.settings;
      continue;
    }
    const changes = row.changes.map(change => isOwn(change) && dropped.includes(change.path)
      ? { ...change, replacedBy: version, replacedValue: JSON.stringify({ value: getPath(row.settings, change.path) }) }
      : change);
    if (dropped.length === own.length) {
      await ctx.db.patch(row._id, { status: 'cancelled', replacedBy: version, changes });
      continue;
    }
    const before = previous;
    const settings = dropped.reduce((next, path) => setPath(next, path, getPath(before, path)), row.settings);
    await ctx.db.patch(row._id, { replacedBy: version, changes, settings });
    previous = settings;
  }
}

/** Undo of a scheduled save: the rows it took over from earlier scheduled versions that haven't started come back. */
export async function restoreReplacedRows(ctx: MutationCtx, now: number, version: number) {
  const rows = await ctx.db.query('affiliateProgramVersions').withIndex('by_replacedBy', q => q.eq('replacedBy', version)).take(MAX_SCHEDULED + 1);
  for (const row of rows) {
    if (row.effectiveAt <= now) continue;
    let settings = row.settings;
    const changes = row.changes.map(change => {
      if (change.replacedBy !== version) return change;
      if (change.replacedValue !== undefined) settings = setPath(settings, change.path, (JSON.parse(change.replacedValue) as { value?: unknown }).value);
      return { path: change.path, before: change.before, after: change.after };
    });
    await ctx.db.patch(row._id, { status: 'active', replacedBy: undefined, settings, changes });
  }
}

/**
 * Re-derives every scheduled version from the version in force now: each keeps its own paths and takes
 * everything else from the version before it. A path whose value now comes from elsewhere is a `from`
 * row naming the active version that supplies it (“also includes vN”), so an undone or cancelled version
 * is never named; a carried row whose value is back where it started is dropped.
 */
export async function rebaseScheduled(ctx: MutationCtx, now: number) {
  const inForce = await programmeAt(ctx, now);
  let previous = inForce.settings;
  /** The version whose own change supplies each path so far; otherwise the version in force. */
  const source = new Map<string, number>();
  for (const row of await scheduledVersions(ctx, now)) {
    const own = ownPaths(row);
    let settings = previous;
    for (const path of own) settings = setPath(settings, path, getPath(row.settings, path));
    // Own and taken-over rows keep their place; own rows say what they change from now.
    const kept: VersionChange[] = row.changes.filter(change => change.from === undefined)
      .map(change => (isOwn(change) ? { path: change.path, before: valueText(change.path, getPath(previous, change.path)), after: change.after } : change));
    const carriedBefore = new Map(row.changes.filter(change => change.from !== undefined).map(change => [change.path, change.before]));
    const carried: VersionChange[] = [];
    for (const path of new Set([...carriedBefore.keys(), ...changedPaths(row.settings, settings)])) {
      if (own.includes(path)) continue;
      const before = carriedBefore.get(path) ?? valueText(path, getPath(row.settings, path));
      const after = valueText(path, getPath(settings, path));
      if (before !== after) carried.push({ path, before, after, from: source.get(path) ?? inForce.version });
    }
    const changes = [...kept, ...carried];
    if (!sameValue(settings, row.settings) || !sameValue(changes, row.changes)) await ctx.db.patch(row._id, { settings, changes });
    for (const path of own) source.set(path, row.version);
    previous = settings;
  }
}
