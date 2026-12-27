import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { assistantNotice, howToShown, pendingTurn } from '../shared/staffAssistant';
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
		createdAt: v.number(), updatedAt: v.number(),
		// Set while a scheduled AI turn answers the staff message it names; the browser shows typing dots.
		pendingTurn: v.optional(pendingTurn)
	}).index('by_tokenIdentifier_and_updatedAt', ['tokenIdentifier', 'updatedAt']),

	staffAssistantMessages: defineTable({
		threadId: v.id('staffAssistantThreads'),
		role: v.union(v.literal('staff'), v.literal('assistant')),
		text: v.string(),
		changeId: v.optional(v.id('staffTaskChanges')),
		// An assistant message the server words by key (AI unavailable, chat off, …); the browser translates it.
		notice: v.optional(assistantNotice),
		// Quick replies the AI offered with a question (which record, …); picking one sends it as the next message.
		choices: v.optional(v.array(v.string())),
		// The guide or page show_how_to showed with this answer; an old chat still shows it.
		howTo: v.optional(howToShown),
		// A staff message that is exactly one of the quick replies the AI offered just before: the AI wrote those words,
		// so they never count as the owner writing a value themselves (an approval reference, staffTasks/engine.ts).
		fromChoice: v.optional(v.boolean()),
		createdAt: v.number()
	}).index('by_threadId_and_createdAt', ['threadId', 'createdAt']),

	// The answer being written right now, at most one row per thread, gone once it is stored (liveWords.ts).
	staffAssistantWords: defineTable({
		threadId: v.id('staffAssistantThreads'),
		// The staff message it answers, as in pendingTurn.
		messageId: v.id('staffAssistantMessages'),
		text: v.string()
	}).index('by_threadId', ['threadId']),

	// One row per card: prepared by the server, run only by its asker's Confirm. An undo is a new row (undoOf).
	staffTaskChanges: defineTable(staffTaskChangeFields)
		// The shared history: every owner sees every Ask AI change from the last 30 days.
		.index('by_createdAt', ['createdAt'])
		// One person's own changes, newest first: the chat's list_recent_changes ("undo that").
		.index('by_requesterTokenIdentifier_and_createdAt', ['requesterTokenIdentifier', 'createdAt'])
		// One pending card per thread (threadId undefined: the person's cards from outside any thread).
		.index('by_requesterTokenIdentifier_and_threadId_and_status', ['requesterTokenIdentifier', 'threadId', 'status'])
		.index('by_threadId_and_createdAt', ['threadId', 'createdAt'])
		.index('by_undoOf', ['undoOf'])
		// Changes whose own undo limit reaches past the 30-day list (a cost method change until it starts): those in place
		// (undoPutsBack missing) apart from open redos (true).
		.index('by_undoPutsBack_and_undoUntil', ['undoPutsBack', 'undoUntil'])
};
