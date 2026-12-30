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

/** Each calendar's columns are rows of one table: staff people, or villas. */
const COLUMN_TABLE = { staff: 'staff', hotel: 'properties' } as const;

/**
 * Column ids, de-duplicated and checked to be ids of the calendar's own table, so a stored list
 * can never break a query that validates them (the staff calendar's next-appointment lookup).
 */
function columnIds(ctx: QueryCtx, calendar: CalendarSurface, ids: string[] | undefined, label: string) {
  if (ids === undefined) return undefined;
  if (ids.length > MAX_CALENDAR_COLUMNS) {
    throw new ConvexError({ code: 'INVALID_CALENDAR_PREFERENCES', message: `${label} lists too many columns.` });
  }
  if (ids.some(id => id.length > 64 || ctx.db.normalizeId(COLUMN_TABLE[calendar], id) !== id)) {
    throw new ConvexError({ code: 'INVALID_CALENDAR_PREFERENCES', message: `${label} has an invalid column.` });
  }
  return [...new Set(ids)];
}

export const get = staffQuery({
  capability: ['operations', 'bookings'],
  args: { calendar: calendarSurface },
  returns: calendarPreferencesResult,
  handler: async (ctx, { calendar }) => {
    const row = await own(ctx, ctx.staff.tokenIdentifier, calendar);
    if (!row) return null;
    const { calendar: surface, view, colorBy, density, columnOrder, hiddenColumns, updatedAt } = row;
    return { calendar: surface, view, colorBy, density, columnOrder, hiddenColumns, updatedAt };
  },
});

/** Merges only the given fields into this person's preferences; omitted fields keep their value. */
export const update = staffMutation({
  capability: ['operations', 'bookings'],
  args: { calendar: calendarSurface, ...calendarPreferenceChanges },
  returns: v.null(),
  handler: async (ctx, { calendar, ...changes }) => {
    const fields = {
      ...changes,
      ...(changes.columnOrder ? { columnOrder: columnIds(ctx, calendar, changes.columnOrder, 'Column order') } : {}),
      ...(changes.hiddenColumns ? { hiddenColumns: columnIds(ctx, calendar, changes.hiddenColumns, 'Hidden columns') } : {}),
      updatedAt: Date.now(),
    };
    const { tokenIdentifier } = ctx.staff;
    const row = await own(ctx, tokenIdentifier, calendar);
    if (row) await ctx.db.patch(row._id, fields);
    else await ctx.db.insert('calendarPreferences', { tokenIdentifier, calendar, ...fields });
    return null;
  },
});

/** Back to the calendar's defaults. */
export const reset = staffMutation({
  capability: ['operations', 'bookings'],
  args: { calendar: calendarSurface },
  returns: v.null(),
  handler: async (ctx, { calendar }) => {
    const row = await own(ctx, ctx.staff.tokenIdentifier, calendar);
    if (row) await ctx.db.delete(row._id);
    return null;
  },
});
