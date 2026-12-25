import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { staffMutation, staffQuery } from '../auth/model';
import { identityPhone, maskContact, phoneLookupDigits, phoneMatchDigits } from '../shared/phone';
import { assertCustomerCanLink, requireCustomerSection } from './private/customerAccess';
import { erasingProfiles, withoutErasing } from './private/customerScope';
import { appendRecordHistory } from '../audit/model';

/**
 * Chats linked to a customer (Customers Phase 4a). Every link is a staff action, from the chat or the
 * profile; nothing links itself. A WhatsApp chat whose number (the sender's own, from WhatsApp) is
 * exactly one active customer's phone, with no other profile holding it in any stored form, shows that
 * customer as a one-tap suggestion. Every change writes a `conversationCustomer` history row with the
 * link before and after; writes send the link the screen showed, so a change made meanwhile is refused.
 */

const CONVERSATIONS = 20;
/** Chats offered per contact form when linking from a profile. */
const CHOICES_PER_FORM = 5;
const CHOICES = 10;
export const CHAT_LINKS = 'conversationCustomer';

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

/** Writes a chat's link and its history row, and returns the new link. */
async function writeLink(ctx: MutationCtx, chat: Doc<'conversations'>, customerId: Id<'customers'> | null, actor: string) {
	const before = linkOf(chat);
	await ctx.db.patch(chat._id, { customerId: customerId ?? undefined, customerLink: { source: 'staff' as const, at: Date.now(), by: actor } });
	await appendRecordHistory(ctx, {
		entityType: CHAT_LINKS, entityId: chat._id, actor, kind: customerId ? 'linked' : 'unlinked',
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
	const [only] = await withoutErasing(ctx, [...found.values()], customer => customer._id);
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
		requireCustomerSection(ctx.staff, 'chats');
		if ((await erasingProfiles(ctx, [customerId])).size) return { items: [], more: false };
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
		requireCustomerSection(ctx.staff, 'chats');
		const customer = await ctx.db.get(args.customerId);
		if (!customer || (await erasingProfiles(ctx, [customer._id])).size) return [];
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
		const chats = (await withoutErasing(ctx, [...found.values()], chat => chat.customerId)).filter(chat => chat.customerId !== customer._id).slice(0, CHOICES);
		const names = await customerNames(ctx, chats.map(chat => chat.customerId));
		return chats.map(chat => ({ ...chatView(chat), linkedTo: chat.customerId ? names.get(chat.customerId) ?? null : null, contact: maskContact(chat.visitorPhone, chat.visitorEmail) }));
	}
});

/** The chat's customer, for the chat panel. */
export const conversationCustomer = staffQuery({
	capability: 'customers',
	args: { conversationId: v.id('conversations') },
	handler: async (ctx, { conversationId }) => {
		requireCustomerSection(ctx.staff, 'chats');
		const chat = await ctx.db.get(conversationId);
		if (!chat) return null;
		const erasing = (await erasingProfiles(ctx, [chat.customerId])).size > 0;
		const customer = chat.customerId && !erasing ? await ctx.db.get(chat.customerId) : null;
		const suggested = customer || erasing ? null : await phoneSuggestion(ctx, chat);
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
		requireCustomerSection(ctx.staff, 'chats');
		const chat = await ctx.db.get(args.conversationId);
		if (!chat) throw new ConvexError('Chat not found');
		const customer = assertCustomerCanLink(await ctx.db.get(args.customerId));
		expectLink(chat, args.expected, 'chat');
		if (chat.customerId === customer._id && chat.customerLink?.source === 'staff') return linkOf(chat);
		return await writeLink(ctx, chat, customer._id, ctx.staff.email);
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
		requireCustomerSection(ctx.staff, 'chats');
		const chat = await ctx.db.get(args.conversationId);
		if (!chat) throw new ConvexError('Chat not found');
		const suggested = await phoneSuggestion(ctx, chat);
		if (suggested?._id !== args.customerId) throw new ConvexError('This match changed. Check the chat again.');
		assertCustomerCanLink(suggested);
		return await writeLink(ctx, chat, suggested._id, ctx.staff.email);
	}
});

/** Staff unlink a chat; it is then decided, so its number no longer suggests anyone. */
export const unlinkConversation = staffMutation({
	capability: 'customers',
	args: { conversationId: v.id('conversations'), expected: linkArg },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'chats');
		const chat = await ctx.db.get(args.conversationId);
		if (!chat) throw new ConvexError('Chat not found');
		expectLink(chat, args.expected, 'chat');
		if (!chat.customerId) return linkOf(chat);
		return await writeLink(ctx, chat, null, ctx.staff.email);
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
		requireCustomerSection(ctx.staff, 'chats');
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
