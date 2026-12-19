import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { staffTaskChangeFields } from './staffTasks/validators';

// Owned by concierge; assembled only by convex/schema.ts.
export const conciergeTables = {

	// Owner-maintained evidence, independent from the retired question/answer bank.
	businessFacts: defineTable({
		title: v.string(), body: v.string(), searchText: v.string(), source: v.string(),
		propertyId: v.optional(v.id('properties')),
		status: v.union(v.literal('draft'), v.literal('approved'), v.literal('archived')),
		revision: v.number(), createdAt: v.number(), updatedAt: v.number(),
		createdByAdminEmail: v.string(), updatedByAdminEmail: v.string()
	})
		.index('by_status_and_updatedAt', ['status', 'updatedAt'])
		.searchIndex('search_text', { searchField: 'searchText', filterFields: ['status', 'propertyId'] }),


	chatUnknownQuestions: defineTable({
		propertyId: v.optional(v.id('properties')),
		propertySlug: v.optional(v.string()),
		sessionId: v.optional(v.id('conversations')),
		userQuestion: v.string(),
		normalizedQuestion: v.string(),
		detectedTopic: v.optional(v.string()),
		userId: v.optional(v.string()),
		pageUrl: v.optional(v.string()),
		status: v.union(v.literal('new'), v.literal('resolved'), v.literal('ignored')),
		adminNotified: v.boolean(),
		resolvedFactId: v.optional(v.id('businessFacts')),
		resolvedSource: v.optional(
			v.union(
				v.literal('settings'),
				v.literal('property_details'),
				v.literal('services'),
				v.literal('pricing_availability')
			)
		),
		createdAt: v.number(),
		updatedAt: v.number(),
		resolvedAt: v.optional(v.number()),
		ignoredAt: v.optional(v.number())
	})
		.index('by_createdAt', ['createdAt'])
		.index('by_status_and_createdAt', ['status', 'createdAt'])
		.index('by_status_and_normalizedQuestion', ['status', 'normalizedQuestion'])
		.index('by_status_and_normalizedQuestion_and_propertyId', ['status', 'normalizedQuestion', 'propertyId'])
		.index('by_propertySlug', ['propertySlug'])
		.index('by_propertyId_and_status_and_createdAt', ['propertyId', 'status', 'createdAt'])
		.index('by_sessionId_and_normalizedQuestion', ['sessionId', 'normalizedQuestion'])
		.index('by_sessionId', ['sessionId'])
		.searchIndex('search_userQuestion', { searchField: 'userQuestion', filterFields: ['status'] }),

	// Ask AI (owners' internal assistant). A thread belongs to the one person who started it.
	staffAssistantThreads: defineTable({
		tokenIdentifier: v.string(), email: v.string(), title: v.string(),
		createdAt: v.number(), updatedAt: v.number()
	}).index('by_tokenIdentifier_and_updatedAt', ['tokenIdentifier', 'updatedAt']),

	staffAssistantMessages: defineTable({
		threadId: v.id('staffAssistantThreads'),
		role: v.union(v.literal('staff'), v.literal('assistant')),
		text: v.string(),
		changeId: v.optional(v.id('staffTaskChanges')),
		createdAt: v.number()
	}).index('by_threadId_and_createdAt', ['threadId', 'createdAt']),

	// One row per card: prepared by the server, run only by its asker's Confirm. An undo is a new row (undoOf).
	staffTaskChanges: defineTable(staffTaskChangeFields)
		// The shared history: every owner sees every Ask AI change from the last 30 days.
		.index('by_createdAt', ['createdAt'])
		// One pending card per thread (threadId undefined: the person's cards from outside any thread).
		.index('by_requesterTokenIdentifier_and_threadId_and_status', ['requesterTokenIdentifier', 'threadId', 'status'])
		.index('by_threadId_and_createdAt', ['threadId', 'createdAt'])
		.index('by_undoOf', ['undoOf'])
};
