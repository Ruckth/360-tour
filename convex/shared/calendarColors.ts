/**
 * Calendar colour vocabulary shared by the backend validators and the admin calendar.
 *
 * Staff and villas store one preset key. The browser maps each key to a CSS token that has a
 * light-mode and a dark-mode shade (src/app.css `--calendar-<key>`), checked for contrast by
 * tests/unit/admin-contrast.test.ts. Older staff rows keep the hex colour they were created with.
 */
export const CALENDAR_COLOR_KEYS = ['blue', 'teal', 'green', 'lime', 'amber', 'orange', 'red', 'pink', 'violet', 'slate'] as const;
export type CalendarColorKey = (typeof CALENDAR_COLOR_KEYS)[number];

export function isCalendarColorKey(value: unknown): value is CalendarColorKey {
  return typeof value === 'string' && (CALENDAR_COLOR_KEYS as readonly string[]).includes(value);
}

/** A stored colour is a preset key, or a `#rgb`/`#rrggbb` value kept from before the presets. */
export function isStoredCalendarColor(value: string) {
  return isCalendarColorKey(value) || /^#([\da-f]{3}|[\da-f]{6})$/i.test(value);
}

/** What an event's colour means. `resource` is the column: the staff member or the villa. */
export const CALENDAR_COLOR_BY = ['status', 'service', 'resource'] as const;
export type CalendarColorBy = (typeof CALENDAR_COLOR_BY)[number];

export const CALENDAR_DENSITIES = ['compact', 'comfortable', 'spacious'] as const;
export type CalendarDensity = (typeof CALENDAR_DENSITIES)[number];

export const CALENDAR_SURFACES = ['staff', 'hotel'] as const;
export type CalendarSurface = (typeof CALENDAR_SURFACES)[number];

/** The staff calendar shows at most this many active people (services/admin.listSchedule)… */
export const MAX_ACTIVE_CALENDAR_STAFF = 200;
/** …plus at most this many archived people who still have appointments in the shown range. */
export const MAX_ARCHIVED_CALENDAR_STAFF = 100;
/**
 * Upper bound for remembered column ids. It covers every column either calendar can show (staff:
 * active + archived; villas: 100), so every visible column can always be reordered and hidden.
 */
export const MAX_CALENDAR_COLUMNS = MAX_ACTIVE_CALENDAR_STAFF + MAX_ARCHIVED_CALENDAR_STAFF;
