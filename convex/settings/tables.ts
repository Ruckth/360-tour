import { settingsPublicProfileResult } from './validators';
import { appointmentAudit } from '../shared/appointmentAudit';
import { cashierRulesFields } from '../shared/staffTypes';
import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { bookingRulesValidator, chatReplyLimitsValidator, siteModeValidator } from '../shared/siteSettings';
import { calendarPreferenceFields, guestPaymentConfigValidator } from './validators';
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

 recordChanges: defineTable({
  entityType: v.string(), entityId: v.string(), recordedAt: v.number(),
  effectiveAt: v.number(), actor: v.string(), kind: v.string(),
  appointmentId: v.optional(v.id('appointments')), at: v.optional(v.number()),
  appointmentAudit: v.optional(appointmentAudit),
  reason: v.optional(v.string()), before: v.optional(v.any()), after: v.optional(v.any())
 }).index('by_appointmentId_and_at', ['appointmentId', 'at']).index('by_entityType_and_entityId_and_recordedAt', ['entityType', 'entityId', 'recordedAt'])
   .index('by_entityType_and_recordedAt', ['entityType', 'recordedAt']),

	configurationHistoryIndex: defineTable({
		entityType: v.union(v.literal('property'), v.literal('room')),
		entityId: v.string(),
		propertyId: v.id('properties'),
		name: v.string(),
		slug: v.string(),
		deleted: v.boolean(),
		updatedAt: v.number()
	})
		.index('by_entityType_and_entityId', ['entityType', 'entityId'])
		.index('by_propertyId_and_entityType', ['propertyId', 'entityType'])
		.index('by_entityType_and_deleted', ['entityType', 'deleted']),


	// Admin-editable business profile; a single row with key 'default'. Missing fields fall back to lib/siteSettings defaults.
	siteSettings: defineTable({
		key: v.literal('default'),
		bookingRules: v.optional(bookingRulesValidator),
		chatReplyLimits: v.optional(chatReplyLimitsValidator),
		revision: v.optional(v.number()),
		businessName: v.optional(settingsPublicProfileResult.fields.businessName),
		tagline: v.optional(settingsPublicProfileResult.fields.tagline),
		contactEmail: v.optional(settingsPublicProfileResult.fields.contactEmail),
		contactPhone: v.optional(settingsPublicProfileResult.fields.contactPhone),
		whatsapp: v.optional(settingsPublicProfileResult.fields.whatsapp),
		lineId: v.optional(settingsPublicProfileResult.fields.lineId),
		lineUrl: v.optional(settingsPublicProfileResult.fields.lineUrl),
		address: v.optional(settingsPublicProfileResult.fields.address),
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
