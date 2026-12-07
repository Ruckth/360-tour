import { v } from 'convex/values';
import { CALENDAR_COLOR_BY, CALENDAR_DENSITIES, CALENDAR_SURFACES } from '../shared/calendarColors';
import { guestPolicyValidator } from '../shared/guestPolicyValidators';
import { siteModeValidator } from '../shared/siteSettings';

const literals = <T extends string>(values: readonly T[]) => v.union(...values.map(value => v.literal(value)));
export const calendarSurface = literals(CALENDAR_SURFACES);
export const calendarView = literals(['month', 'week', 'day', 'days', 'agenda', 'resource'] as const);
/** Every field is optional: a missing field means "use the calendar's default". */
export const calendarPreferenceChanges = {
  view: v.optional(calendarView),
  colorBy: v.optional(literals(CALENDAR_COLOR_BY)),
  density: v.optional(literals(CALENDAR_DENSITIES)),
  /** Column ids in the person's order; columns not listed follow in their usual order. */
  columnOrder: v.optional(v.array(v.string())),
  hiddenColumns: v.optional(v.array(v.string())),
};
export const calendarPreferenceFields = { calendar: calendarSurface, ...calendarPreferenceChanges };
export const calendarPreferencesResult = v.union(v.null(), v.object({ ...calendarPreferenceFields, updatedAt: v.number() }));

/** settings/googleReviews.publicLinks: our own Google review links while the switch is on (W9). Never the place ID. */
export const googleReviewLinksResult = v.union(
  v.null(),
  v.object({ readUrl: v.string(), writeUrl: v.union(v.string(), v.null()) }),
);

// Published no-login response contracts. Fields are selected by each owning endpoint.
export const settingsPublicProfileResult = v.object({
"businessName": v.string(),
"tagline": v.string(),
"contactEmail": v.string(),
"contactPhone": v.string(),
"whatsapp": v.string(),
"lineId": v.string(),
"lineUrl": v.string(),
"address": v.string(),
"currency": v.string(),
"timezone": v.string(),
"checkInTime": v.string(),
"checkOutTime": v.string(),
"bookingRules": v.object({
"unpaidHoldMinutes": v.number(),
"chatQuoteValidityMinutes": v.number(),
"preArrivalDaysBefore": v.number(),
"reviewDaysAfter": v.number(),
"minNights": v.number(),
"maxAdvanceDays": v.number(),
"sameDayCutoff": v.string(),
}),
"guestPolicy": guestPolicyValidator,
"siteMode": siteModeValidator,
"allInRates": v.boolean(),
});
