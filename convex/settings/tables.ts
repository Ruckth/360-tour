import { settingsPublicProfileResult } from './validators';
import { cashierRulesFields } from '../shared/staffTypes';
import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { bookingRulesValidator, channelAiValidator, chatReplyLimitsValidator, siteModeValidator } from '../shared/siteSettings';
import { calendarPreferenceFields, guestPaymentConfigValidator, howToCounts } from './validators';
import { googleReviewSettings } from '../shared/googleReviews';

import { intakePlacementsValidator, intakePreferencesValidator, propertyIntakePolicyValidator } from '../shared/intakeCatalog';

import { intakeDocumentTypeValidator } from '../shared/intakeRules';
import { scanCountsValidator, scanDeviceValidator } from '../shared/guestDocumentScanMetrics';

// Owned by settings; assembled only by convex/schema.ts.
export const settingsTables = {
 guestDocumentScanDaily: defineTable({
  propertyId: v.id('properties'),
  slot: v.number(),
  day: v.string(),
  document: intakeDocumentTypeValidator,
  device: scanDeviceValidator,
  counts: scanCountsValidator,
 }).index('by_propertyId_and_slot_and_document_and_device', ['propertyId', 'slot', 'document', 'device']),

 /** How often each how-to guide was opened, finished and helped, per day. No names: nobody is measured by it. */
 howToUse: defineTable({ guide: v.string(), slot: v.number(), day: v.string(), counts: howToCounts }).index('by_guide_and_slot', ['guide', 'slot']),

 /** What people asked Ask AI how to do that has no guide yet: one row per topic, in the AI's words. Never who asked, or the question. */
 howToMissing: defineTable({ topic: v.string(), times: v.number(), lastAt: v.number() }).index('by_topic', ['topic']).index('by_lastAt', ['lastAt']),

 intakeProfileRevisions: defineTable({
  target: v.string(),
  preferences: intakePreferencesValidator,
  placements: v.optional(intakePlacementsValidator),
  propertyPolicy: v.optional(propertyIntakePolicyValidator),
  effectiveAt: v.number(),
  publishedBy: v.string(),
 }).index('by_target', ['target']),

 /** One signed-in staff member's layout for one admin calendar; it follows them across devices. */
 calendarPreferences: defineTable({ tokenIdentifier: v.string(), ...calendarPreferenceFields, updatedAt: v.number() })
  .index('by_tokenIdentifier_and_calendar', ['tokenIdentifier', 'calendar']),

 cashierRules: defineTable({ key: v.literal('default'), ...cashierRulesFields, revision: v.number(), updatedAt: v.number(), updatedByEmail: v.string() }).index('by_key', ['key']),

	// Admin-editable business profile; a single row with key 'default'. Missing fields fall back to lib/siteSettings defaults.
	siteSettings: defineTable({
		key: v.literal('default'),
		bookingRules: v.optional(bookingRulesValidator),
		chatReplyLimits: v.optional(chatReplyLimitsValidator),
		/** Whether the AI answers on each connected chat app (settings.ts `setChannelAi`); missing: model.ts `channelAiOn`. */
		channelAi: v.optional(channelAiValidator),
		/** Setup list rows the owner said the resort does not use (settings.ts `setSetupUse`). */
		setupNotUsed: v.optional(v.array(v.string())),
		revision: v.optional(v.number()),
		businessName: v.optional(settingsPublicProfileResult.fields.businessName),
		tagline: v.optional(settingsPublicProfileResult.fields.tagline),
		contactEmail: v.optional(settingsPublicProfileResult.fields.contactEmail),
		contactPhone: v.optional(settingsPublicProfileResult.fields.contactPhone),
		whatsapp: v.optional(settingsPublicProfileResult.fields.whatsapp),
		lineId: v.optional(settingsPublicProfileResult.fields.lineId),
		lineUrl: v.optional(settingsPublicProfileResult.fields.lineUrl),
		address: v.optional(settingsPublicProfileResult.fields.address),
		mapsUrl: v.optional(settingsPublicProfileResult.fields.mapsUrl),
		currency: v.optional(settingsPublicProfileResult.fields.currency),
		timezone: v.optional(settingsPublicProfileResult.fields.timezone),
		checkInTime: v.optional(settingsPublicProfileResult.fields.checkInTime),
		checkOutTime: v.optional(settingsPublicProfileResult.fields.checkOutTime),
		cancellationPolicy: v.optional(v.string()),
		/** W11: bumped only when a guest policy fact changes (shared/guestPolicy); stays and reviews pin it. */
		policyRevision: v.optional(v.number()),
		/** W11 guest switches (shared/siteSettings GuestSwitches); missing means the default (off / demo). */
		siteMode: v.optional(siteModeValidator),
		allInRates: v.optional(v.boolean()),
		/** W10a guest information switches (shared/siteSettings GuestInfoSwitches); missing means off. */
		guestFaq: v.optional(v.boolean()),
		guestPolicyPanels: v.optional(v.boolean()),
		/** W1a: transfer account, switches and check window (settings/guestPayments.ts); missing means everything off. */
		guestPaymentConfig: v.optional(guestPaymentConfigValidator),
		ai: v.optional(
			v.object({
				tone: v.optional(v.string()),
				extraInstructions: v.optional(v.string()),
				maxWords: v.optional(v.number()),
				fastReplies: v.optional(v.boolean())
			})
		),
		email: v.optional(
			v.object({
				fromName: v.optional(v.string()),
				ownerNotificationEmail: v.optional(v.string()),
				footer: v.optional(v.string())
			})
		),
		/** Our Google place ID and review links (W9); never anything copied from Google. */
		googleReviews: v.optional(googleReviewSettings),
		updatedAt: v.number(),
		updatedByEmail: v.string()
	}).index('by_key', ['key'])
};
