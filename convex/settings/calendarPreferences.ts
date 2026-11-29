import { ConvexError, v } from 'convex/values';
import { staffMutation, staffQuery } from '../auth/model';
import type { QueryCtx } from '../_generated/server';
import { MAX_CALENDAR_COLUMNS, type CalendarSurface } from '../shared/calendarColors';
import { calendarPreferenceChanges, calendarPreferencesResult, calendarSurface } from './validators';

// Both admin calendars require operations access; each person reads and writes only their own row,
// keyed by the signed-in identity and never by an argument.
function own(ctx: QueryCtx, tokenIdentifier: string, calendar: CalendarSurface) {
  return ctx.db.query('calendarPreferences')
    .withIndex('by_tokenIdentifier_and_calendar', q => q.eq('tokenIdentifier', tokenIdentifier).eq('calendar', calendar))
    .unique();
}

function columnIds(ids: string[] | undefined, label: string) {
  if (ids === undefined) return undefined;
  if (ids.length > MAX_CALENDAR_COLUMNS || ids.some(id => !id || id.length > 64)) {
    throw new ConvexError({ code: 'INVALID_CALENDAR_PREFERENCES', message: `${label} lists too many or invalid columns.` });
  }
  return [...new Set(ids)];
}

export const get = staffQuery({
  capability: 'operations',
  args: { calendar: calendarSurface },
  returns: calendarPreferencesResult,
  handler: async (ctx, { calendar }) => {
    const row = await own(ctx, ctx.staff.tokenIdentifier, calendar);
    if (!row) return null;
    const { calendar: surface, view, colorBy, density, columnOrder, hiddenColumns, updatedAt } = row;
    return { calendar: surface, view, colorBy, density, columnOrder, hiddenColumns, updatedAt };
  },
});

/** Merges the given fields into this person's preferences; omitted fields keep their value. */
export const update = staffMutation({
  capability: 'operations',
  args: { calendar: calendarSurface, ...calendarPreferenceChanges },
  returns: v.null(),
  handler: async (ctx, { calendar, ...changes }) => {
    const fields = {
      ...changes,
      ...(changes.columnOrder ? { columnOrder: columnIds(changes.columnOrder, 'Column order') } : {}),
      ...(changes.hiddenColumns ? { hiddenColumns: columnIds(changes.hiddenColumns, 'Hidden columns') } : {}),
      updatedAt: Date.now(),
    };
    const { tokenIdentifier } = ctx.staff;
    const row = await own(ctx, tokenIdentifier, calendar);
    if (row) await ctx.db.patch(row._id, fields);
    else await ctx.db.insert('calendarPreferences', { tokenIdentifier, calendar, ...fields });
    return null;
  },
});

/** Back to the calendar's defaults. The row stays, empty, so what a device remembered before never returns. */
export const reset = staffMutation({
  capability: 'operations',
  args: { calendar: calendarSurface },
  returns: v.null(),
  handler: async (ctx, { calendar }) => {
    const { tokenIdentifier } = ctx.staff;
    const row = await own(ctx, tokenIdentifier, calendar);
    const empty = { tokenIdentifier, calendar, updatedAt: Date.now() };
    if (row) await ctx.db.replace(row._id, empty);
    else await ctx.db.insert('calendarPreferences', empty);
    return null;
  },
});
