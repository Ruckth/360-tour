import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { internalMutation, staffMutation, staffQuery } from '../auth/model';
import { guestCandidates } from '../bookings/model';
import { appendRecordHistory } from '../settings/model';
import { identityPhone, maskContact, phoneLookupDigits } from '../shared/phone';
import { assertCustomerCanLink, pageSize, requireCompanyScope } from './private/customerAccess';

/**
 * Chats and reviews linked to a customer (Customers Phase 4a). A WhatsApp chat links itself only when
 * the number WhatsApp gives is exactly one active customer's phone (the same E.164); every other link
 * is a staff action, from the chat or the profile. A review is linked by staff only, never by its
 * author's name. Every change writes a history row (`conversationCustomer`, `reviewCustomer`) with the
 * link before and after; writes send the link the screen showed, so a change made meanwhile is refused.
 */

const CONVERSATIONS = 20;
const REVIEWS = 20;
/** Chats offered per contact form when linking from a profile. */
const CHOICES_PER_FORM = 5;
const CHOICES = 10;
export const CHAT_LINKS = 'conversationCustomer';
export const REVIEW_LINKS = 'reviewCustomer';

const linkArg = v.object({ customerId: v.union(v.id('customers'), v.null()), source: v.union(v.literal('auto'), v.literal('staff'), v.null()) });
type Link = { customerId: Id<'customers'> | null; source: 'auto' | 'staff' | null };
type Linked = { customerId?: Id<'customers'>; customerLink?: { source: 'auto' | 'staff'; at: number; by: string } };

const linkOf = (doc: Linked): Link => ({ customerId: doc.customerId ?? null, source: doc.customerLink?.source ?? null });

function expectLink(doc: Linked, expected: Link, what: string) {
	const current = linkOf(doc);
	if (current.customerId !== expected.customerId || current.source !== expected.source) throw new ConvexError(`This ${what}’s customer changed. Check it again.`);
}

/** Writes a chat's or review's link and its history row, and returns the new link. Reviews are only ever linked by staff. */
async function writeLink(ctx: MutationCtx, target: { table: 'conversations'; doc: Doc<'conversations'> } | { table: 'reviews'; doc: Doc<'reviews'> }, customerId: Id<'customers'> | null, source: 'auto' | 'staff', actor: string) {
	const before = linkOf(target.doc);
	const at = Date.now();
	if (target.table === 'conversations') await ctx.db.patch(target.doc._id, { customerId: customerId ?? undefined, customerLink: { source, at, by: actor } });
	else await ctx.db.patch(target.doc._id, { customerId: customerId ?? undefined, customerLink: { source: 'staff', at, by: actor } });
	await appendRecordHistory(ctx, {
		entityType: target.table === 'conversations' ? CHAT_LINKS : REVIEW_LINKS, entityId: target.doc._id, actor, kind: customerId ? 'linked' : 'unlinked',
		before, after: { customerId, source, origin: source === 'auto' ? 'system' : 'staff' },
	});
	return { customerId, source };
}

async function customerNames(ctx: QueryCtx, ids: readonly (Id<'customers'> | undefined)[]) {
	const unique = [...new Set(ids.filter((id): id is Id<'customers'> => Boolean(id)))];
	const docs = await Promise.all(unique.map(id => ctx.db.get(id)));
	return new Map(unique.map((id, i) => [id as string, docs[i]?.name ?? 'Unknown customer']));
}

function chatView(chat: Doc<'conversations'>) {
	return {
		_id: chat._id, channel: chat.channel, name: chat.visitorName?.trim() || null, startedAt: chat.createdAt,
		lastAt: chat.latestMessageAt ?? chat.lastActivityAt ?? chat.createdAt, link: linkOf(chat), linkedAt: chat.customerLink?.at ?? null,
	};
}

/** Chats linked to this customer, newest first (at most 20, `more` when there are others). */
export const customerConversations = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		requireCompanyScope(ctx.staff);
		const rows = await ctx.db.query('conversations').withIndex('by_customerId_and_createdAt', q => q.eq('customerId', customerId)).order('desc').take(CONVERSATIONS + 1);
		return { items: rows.slice(0, CONVERSATIONS).map(chatView), more: rows.length > CONVERSATIONS };
	}
});

/**
 * Chats to link from a profile: WhatsApp chats from the profile's phone (any stored digit form), chats
 * whose contact or details match its phone or email, or staff's own search, at most 10. Each says who it is linked to now, if anyone.
 */
export const conversationChoices = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), query: v.optional(v.string()) },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		const customer = await ctx.db.get(args.customerId);
		if (!customer) return [];
		const typed = args.query?.trim().slice(0, 100) ?? '';
		const terms = typed.length >= 2 ? [typed] : [...(customer.phone ? phoneLookupDigits(customer.phone) : []), ...(customer.email ? [customer.email.trim().toLowerCase()] : [])];
		const found = new Map<string, Doc<'conversations'>>();
		// WhatsApp chats are keyed by the sender's number: an exact index read per digit form.
		if (typed.length < 2 && customer.phone) {
			for (const digits of phoneLookupDigits(customer.phone).slice(0, 9)) {
				for (const chat of await ctx.db.query('conversations').withIndex('by_visitor', q => q.eq('visitorId', `whatsapp:${digits}`)).take(CHOICES_PER_FORM)) found.set(chat._id, chat);
			}
		}
		for (const term of terms.slice(0, 9)) {
			for (const chat of await ctx.db.query('conversations').withSearchIndex('search_adminSearchText', q => q.search('adminSearchText', term)).take(CHOICES_PER_FORM)) found.set(chat._id, chat);
		}
		const chats = [...found.values()].filter(chat => chat.customerId !== customer._id).slice(0, CHOICES);
		const names = await customerNames(ctx, chats.map(chat => chat.customerId));
		return chats.map(chat => ({ ...chatView(chat), linkedTo: chat.customerId ? names.get(chat.customerId) ?? null : null, contact: maskContact(chat.visitorPhone, chat.visitorEmail) }));
	}
});

/** The chat's customer, for the chat panel. */
export const conversationCustomer = staffQuery({
	capability: 'customers',
	args: { conversationId: v.id('conversations') },
	handler: async (ctx, { conversationId }) => {
		requireCompanyScope(ctx.staff);
		const chat = await ctx.db.get(conversationId);
		if (!chat) return null;
		const customer = chat.customerId ? await ctx.db.get(chat.customerId) : null;
		return {
			link: linkOf(chat), linkedAt: chat.customerLink?.at ?? null,
			customer: customer ? { _id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email), mergedInto: customer.mergedInto ?? null } : null,
		};
	}
});

/** Staff link a chat to a customer (replacing any link), from the chat or the profile. */
export const linkConversation = staffMutation({
	capability: 'customers',
	args: { conversationId: v.id('conversations'), customerId: v.id('customers'), expected: linkArg },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		const chat = await ctx.db.get(args.conversationId);
		if (!chat) throw new ConvexError('Chat not found');
		const customer = assertCustomerCanLink(await ctx.db.get(args.customerId));
		expectLink(chat, args.expected, 'chat');
		if (chat.customerId === customer._id && chat.customerLink?.source === 'staff') return linkOf(chat);
		return await writeLink(ctx, { table: 'conversations', doc: chat }, customer._id, 'staff', ctx.staff.email);
	}
});

/** Staff unlink a chat. The automatic link never comes back: the staff decision stays. */
export const unlinkConversation = staffMutation({
	capability: 'customers',
	args: { conversationId: v.id('conversations'), expected: linkArg },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		const chat = await ctx.db.get(args.conversationId);
		if (!chat) throw new ConvexError('Chat not found');
		expectLink(chat, args.expected, 'chat');
		if (!chat.customerId) return linkOf(chat);
		return await writeLink(ctx, { table: 'conversations', doc: chat }, null, 'staff', ctx.staff.email);
	}
});

/**
 * Links a new WhatsApp chat to its customer when the number WhatsApp gives (the sender's own
 * number, not anything typed) is exactly one active customer's phone, by canonical E.164. Several
 * matches, or one whose phone isn't the same number, leave it for staff. A staff decision stays.
 */
export const autoLinkConversation = internalMutation({
	args: { conversationId: v.id('conversations') },
	handler: async (ctx, { conversationId }) => {
		const chat = await ctx.db.get(conversationId);
		if (!chat || chat.channel !== 'whatsapp' || chat.customerLink) return null;
		const digits = chat.visitorPhone?.trim() ?? '';
		// WhatsApp ids are the full international number in digits.
		const e164 = /^\d{6,15}$/.test(digits) ? identityPhone(`+${digits}`) : undefined;
		if (!e164) return null;
		const candidates = await guestCandidates(ctx, { guestPhone: e164, guestEmailNormalized: undefined });
		if (candidates.length !== 1 || identityPhone(candidates[0].phone) !== e164) return null;
		await writeLink(ctx, { table: 'conversations', doc: chat }, candidates[0]._id, 'auto', 'system');
		return null;
	}
});

async function reviewView(ctx: QueryCtx, review: Doc<'reviews'>) {
	const property = await ctx.db.get(review.propertyId);
	return {
		_id: review._id, rating: review.rating, date: review.date, title: review.title, author: review.authorName, property: property?.name ?? 'Villa',
		status: review.verified ? 'verified' as const : 'unverified' as const, link: linkOf(review), linkedAt: review.customerLink?.at ?? null,
	};
}

/** Reviews linked to this customer, latest first (at most 20). */
export const customerReviews = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		requireCompanyScope(ctx.staff);
		const rows = await ctx.db.query('reviews').withIndex('by_customerId_and_date', q => q.eq('customerId', customerId)).order('desc').take(REVIEWS + 1);
		return { items: await Promise.all(rows.slice(0, REVIEWS).map(review => reviewView(ctx, review))), more: rows.length > REVIEWS };
	}
});

/** Reviews to link from a profile, latest first, a page at a time; each says who it is linked to now. */
export const reviewChoices = staffQuery({
	capability: 'customers',
	args: { paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		pageSize(args.paginationOpts.numItems);
		const result = await ctx.db.query('reviews').withIndex('by_date').order('desc').paginate({ numItems: Math.min(args.paginationOpts.numItems, CHOICES), cursor: args.paginationOpts.cursor });
		const names = await customerNames(ctx, result.page.map(review => review.customerId));
		return { ...result, page: await Promise.all(result.page.map(async review => ({ ...await reviewView(ctx, review), linkedTo: review.customerId ? names.get(review.customerId) ?? null : null }))) };
	}
});

/** Staff link a review to the customer who wrote it (replacing any link). */
export const linkReview = staffMutation({
	capability: 'customers',
	args: { reviewId: v.id('reviews'), customerId: v.id('customers'), expected: linkArg },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		const review = await ctx.db.get(args.reviewId);
		if (!review) throw new ConvexError('Review not found');
		const customer = assertCustomerCanLink(await ctx.db.get(args.customerId));
		expectLink(review, args.expected, 'review');
		if (review.customerId === customer._id) return linkOf(review);
		return await writeLink(ctx, { table: 'reviews', doc: review }, customer._id, 'staff', ctx.staff.email);
	}
});

export const unlinkReview = staffMutation({
	capability: 'customers',
	args: { reviewId: v.id('reviews'), expected: linkArg },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		const review = await ctx.db.get(args.reviewId);
		if (!review) throw new ConvexError('Review not found');
		expectLink(review, args.expected, 'review');
		if (!review.customerId) return linkOf(review);
		return await writeLink(ctx, { table: 'reviews', doc: review }, null, 'staff', ctx.staff.email);
	}
});
