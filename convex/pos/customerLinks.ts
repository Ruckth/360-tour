import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { staffMutation, staffQuery } from '../auth/model';
import { appendRecordHistory } from '../settings/model';
import { identityPhone, maskContact, phoneLookupDigits, phoneMatchDigits } from '../shared/phone';
import { assertCustomerCanLink, requireCompanyScope } from './private/customerAccess';

/**
 * Chats and reviews linked to a customer (Customers Phase 4a). Every link is a staff action, from the
 * chat or the profile; nothing links itself. A WhatsApp chat whose number (the sender's own, from
 * WhatsApp) is exactly one active customer's phone, with no other profile holding it in any stored
 * form, shows that customer as a one-tap suggestion. A review is linked by staff only, never by its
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

const linkArg = v.object({ customerId: v.union(v.id('customers'), v.null()), source: v.union(v.literal('staff'), v.null()) });
type Link = { customerId: Id<'customers'> | null; source: 'staff' | null };
type Linked = { customerId?: Id<'customers'>; customerLink?: { source: 'staff'; at: number; by: string } };
/** Active profiles read per stored phone form; two already rule a suggestion out. */
const MATCHES_PER_FORM = 2;

const linkOf = (doc: Linked): Link => ({ customerId: doc.customerId ?? null, source: doc.customerLink?.source ?? null });

function expectLink(doc: Linked, expected: Link, what: string) {
	const current = linkOf(doc);
	if (current.customerId !== expected.customerId || current.source !== expected.source) throw new ConvexError(`This ${what}’s customer changed. Check it again.`);
}

/** Writes a chat's or review's link and its history row, and returns the new link. Reviews are only ever linked by staff. */
async function writeLink(ctx: MutationCtx, target: { table: 'conversations'; doc: Doc<'conversations'> } | { table: 'reviews'; doc: Doc<'reviews'> }, customerId: Id<'customers'> | null, actor: string) {
	const before = linkOf(target.doc);
	const fields = { customerId: customerId ?? undefined, customerLink: { source: 'staff' as const, at: Date.now(), by: actor } };
	if (target.table === 'conversations') await ctx.db.patch(target.doc._id, fields);
	else await ctx.db.patch(target.doc._id, fields);
	await appendRecordHistory(ctx, {
		entityType: target.table === 'conversations' ? CHAT_LINKS : REVIEW_LINKS, entityId: target.doc._id, actor, kind: customerId ? 'linked' : 'unlinked',
		before, after: { customerId, source: 'staff' },
	});
	return { customerId, source: 'staff' as const };
}

/**
 * Who a WhatsApp chat's number suggests, if anyone: only for a chat no one has decided yet (never
 * linked or unlinked), and only when exactly one active customer has that number in any stored form
 * (phoneMatchDigits) and that customer's phone is the same E.164. Never a link: staff confirm it.
 */
async function phoneSuggestion(ctx: QueryCtx, chat: Doc<'conversations'>) {
	if (chat.channel !== 'whatsapp' || chat.customerLink) return null;
	const digits = chat.visitorPhone?.trim() ?? '';
	// WhatsApp ids are the full international number in digits.
	const e164 = /^\d{6,15}$/.test(digits) ? identityPhone(`+${digits}`) : undefined;
	if (!e164) return null;
	const found = new Map<string, Doc<'customers'>>();
	for (const form of phoneMatchDigits(e164)) {
		for (const customer of await ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', form).eq('archivedAt', undefined)).take(MATCHES_PER_FORM)) {
			if (!customer.mergedInto) found.set(customer._id, customer);
		}
		if (found.size > 1) return null;
	}
	const [only] = found.values();
	return only && identityPhone(only.phone) === e164 ? only : null;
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
		const suggested = customer ? null : await phoneSuggestion(ctx, chat);
		return {
			link: linkOf(chat), linkedAt: chat.customerLink?.at ?? null,
			customer: customer ? { _id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email), mergedInto: customer.mergedInto ?? null } : null,
			suggestion: suggested ? { _id: suggested._id, name: suggested.name, contact: maskContact(suggested.phone, suggested.email) } : null,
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
		return await writeLink(ctx, { table: 'conversations', doc: chat }, customer._id, ctx.staff.email);
	}
});

/**
 * Staff confirm a chat's "Phone matches …" suggestion. The match is checked again here (the chat is
 * still undecided, and its number still suggests exactly this customer, confirmed by E.164), so a tap
 * on a suggestion that has since changed links nobody. Writes a normal staff link.
 */
export const confirmChatSuggestion = staffMutation({
	capability: 'customers',
	args: { conversationId: v.id('conversations'), customerId: v.id('customers') },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		const chat = await ctx.db.get(args.conversationId);
		if (!chat) throw new ConvexError('Chat not found');
		const suggested = await phoneSuggestion(ctx, chat);
		if (suggested?._id !== args.customerId) throw new ConvexError('This match changed. Check the chat again.');
		assertCustomerCanLink(suggested);
		return await writeLink(ctx, { table: 'conversations', doc: chat }, suggested._id, ctx.staff.email);
	}
});

/** Staff unlink a chat; it is then decided, so its number no longer suggests anyone. */
export const unlinkConversation = staffMutation({
	capability: 'customers',
	args: { conversationId: v.id('conversations'), expected: linkArg },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		const chat = await ctx.db.get(args.conversationId);
		if (!chat) throw new ConvexError('Chat not found');
		expectLink(chat, args.expected, 'chat');
		if (!chat.customerId) return linkOf(chat);
		return await writeLink(ctx, { table: 'conversations', doc: chat }, null, ctx.staff.email);
	}
});

/**
 * WhatsApp chats whose number suggests this customer (phoneSuggestion), for a one-tap Link on the
 * profile: found by the profile phone's digit forms (exact `visitorId` reads), at most 5.
 */
export const chatSuggestions = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		requireCompanyScope(ctx.staff);
		const customer = await ctx.db.get(customerId);
		if (!customer?.phone || customer.archivedAt || customer.mergedInto) return [];
		const chats = new Map<string, Doc<'conversations'>>();
		for (const digits of phoneLookupDigits(customer.phone).slice(0, 9)) {
			for (const chat of await ctx.db.query('conversations').withIndex('by_visitor', q => q.eq('visitorId', `whatsapp:${digits}`)).take(CHOICES_PER_FORM)) chats.set(chat._id, chat);
		}
		const suggested = [];
		for (const chat of chats.values()) {
			if ((await phoneSuggestion(ctx, chat))?._id === customerId) suggested.push({ ...chatView(chat), link: linkOf(chat) });
			if (suggested.length >= CHOICES_PER_FORM) break;
		}
		return suggested;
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

/** Villas the review picker can filter by (a resort has a handful). */
const VILLAS = 50;

/**
 * Reviews to link from a profile, latest first, one fixed page of 10 at a time after `cursor` (the
 * `continueCursor` of the page before; null for the first), paged with manual Previous/Next as the
 * To chase queue: no reactive end cursor, so a review added while staff browse never drops a row.
 * Each says who it is linked to now. `propertyId` keeps one villa's reviews (`by_property_date`);
 * `villas` lists the villas to choose from.
 */
export const reviewChoices = staffQuery({
	capability: 'customers',
	args: { cursor: v.union(v.string(), v.null()), propertyId: v.optional(v.union(v.id('properties'), v.null())) },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		const propertyId = args.propertyId ?? null;
		const reviews = propertyId ? ctx.db.query('reviews').withIndex('by_property_date', q => q.eq('propertyId', propertyId)) : ctx.db.query('reviews').withIndex('by_date');
		const result = await reviews.order('desc').paginate({ numItems: CHOICES, cursor: args.cursor });
		const names = await customerNames(ctx, result.page.map(review => review.customerId));
		const villas = (await ctx.db.query('properties').take(VILLAS)).map(property => ({ _id: property._id, name: property.name })).sort((a, b) => a.name.localeCompare(b.name));
		return { ...result, villas, page: await Promise.all(result.page.map(async review => ({ ...await reviewView(ctx, review), linkedTo: review.customerId ? names.get(review.customerId) ?? null : null }))) };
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
		return await writeLink(ctx, { table: 'reviews', doc: review }, customer._id, ctx.staff.email);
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
		return await writeLink(ctx, { table: 'reviews', doc: review }, null, ctx.staff.email);
	}
});
