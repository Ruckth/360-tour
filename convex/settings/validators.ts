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
"mapsUrl": v.string(),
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
"guestFaq": v.boolean(),
"guestPolicyPanels": v.boolean(),
});

/** W1a: the resort's own bank account for guest transfers. `version` bumps whenever any field changes. */
export const transferAccountValidator = v.object({
  bankName: v.string(),
  accountName: v.string(),
  accountNumber: v.string(),
  /** The company's 13-digit tax-ID PromptPay, for our own Thai QR (tag 29). */
  promptPayId: v.optional(v.string()),
  version: v.number(),
});

/** W1a: how guests pay (settings/guestPayments.ts). Every switch is off when missing. */
export const guestPaymentConfigValidator = v.object({
  revision: v.number(),
  stayGuestTransfer: v.optional(v.boolean()),
  /** W1b-1: guests may pay an order (bill) online. Off when missing; off stops new attempts only. */
  guestOrderPay: v.optional(v.boolean()),
  /** W1b-3: private guest pay pages (/pay/<token>). Off when missing; off stops new links/attempts only. */
  guestPayPages: v.optional(v.boolean()),
  rememberGuestDetails: v.optional(v.boolean()),
  transferAccount: v.optional(transferAccountValidator),
  transferCheckHours: v.optional(v.number()),
  /** Card on Stripe's own checkout page for guests. Off when missing; it needs its own real proof, like Thai QR below. */
  stripeHostedCard: v.optional(v.boolean()),
  /** While card is unproven, only stays booked with this (normalized) email are offered it. */
  stripeCardTrialEmail: v.optional(v.string()),
  /** The trial card payment, refunded in full on this Stripe key; guests see card once the owner confirms it. */
  stripeCardProof: v.optional(v.object({
    configKey: v.string(), paymentIntentId: v.string(), amountMinor: v.number(), provedAt: v.number(),
    confirmedAt: v.optional(v.number()), confirmedBy: v.optional(v.string()),
  })),
  /** W1a-2: Thai QR (PromptPay) on Stripe's own checkout page. Off when missing. */
  stripeHostedPromptPay: v.optional(v.boolean()),
  /** W1a-2: while PromptPay is unproven, only stays booked with this (normalized) email are offered it. */
  stripePromptPayTrialEmail: v.optional(v.string()),
  /**
   * W1a-2: the live bank-app payment and full refund that prove PromptPay on this Stripe account.
   * Recorded when the trial payment's refund succeeds; guests see PromptPay only after the owner
   * confirms it. `apiVersion` is the webhook endpoint's version on the trial payment's events; a stay
   * event at another version sets `staleVersion`, which puts Thai QR back in trial.
   */
  stripePromptPayProof: v.optional(v.object({
    configKey: v.string(),
    paymentIntentId: v.string(),
    apiVersion: v.string(),
    amountMinor: v.optional(v.number()),
    provedAt: v.number(),
    confirmedAt: v.optional(v.number()),
    confirmedBy: v.optional(v.string()),
    staleVersion: v.optional(v.string()),
    staleAt: v.optional(v.number()),
  })),
  /**
   * W1b-2: our own Thai QR screen for bills (a Stripe PaymentIntent, embedded). Off when missing. It
   * needs its own real proof: while unproven only bills whose payer has the switching owner's email
   * are offered it, and guests see it once the owner confirms that test payment (and refunded it).
   */
  stripeEmbeddedPromptPay: v.optional(v.boolean()),
  stripeEmbeddedPromptPayTrialEmail: v.optional(v.string()),
  stripeEmbeddedPromptPayProof: v.optional(v.object({
    configKey: v.string(), paymentIntentId: v.string(), amountMinor: v.number(), provedAt: v.number(), confirmedBy: v.string(),
  })),
  updatedAt: v.number(),
  updatedByEmail: v.string(),
});

/** What a how-to guide's readers did, added up. `stuckAt` counts "I got stuck here" by step, from 0. */
export const howToCounts = v.object({ opened: v.number(), finished: v.number(), helped: v.number(), notYet: v.number(), stuckAt: v.array(v.number()) });
