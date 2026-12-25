import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { deskCustomerQuery, internalMutation } from '../auth/model';
import { formatOrderNumber, formatReceiptNumber } from '../shared/orderMath';
import { looksLikePhone, maskContact, phoneEndingQuery, phoneLast4, phoneLookupDigits } from '../shared/phone';
import { tagNameKey } from '../shared/customerTags';
import { hasOwnList, openCustomerSection } from './private/customerAccess';
import { canAccessCheckoutOrderBranch } from './private/checkoutAccess';
import { onlyToday, reachReader, withoutErasing } from './private/customerScope';
import { findToday } from './private/customerDirectory';
import { readCustomerLens } from './private/customerLensRead';
import { keptCustomer } from './private/guestIdentity';
import { valueRow } from './private/customerValueQueue';

/**
 * Customers search (Customers redesign PR 3): the directory's grouped suggestions, and the one-time job
 * that gives profiles saved before phone endings existed their `phoneLast4`.
 */

/** Hits per suggestion group. */
const GROUP = 5;
/** Rows a 5- or 6-digit ending reads among customers sharing the last 4 digits. */
const ENDING_READ = 50;
/** Customers the fill job looks at per batch. */
const FILL_BATCH = 200;

type CustomerHit = { _id: Id<'customers'>; name: string; contact: ReturnType<typeof maskContact>; tier: Doc<'customerMetrics'>['tier'] | null; why: string };
type RecordHit = { kind: 'booking' | 'bill'; key: string; label: string; customerId: Id<'customers'>; customerName: string; archived: boolean; why: string };
type TagHit = { _id: Id<'customerTags'>; name: string; color: Doc<'customerTags'>['color']; customers?: number; why: string };

/**
 * Suggestions for what staff type in the directory's search box, in three groups of up to 5, each hit
 * saying why it matched: Customers (name words, a phone ending of 4–6 digits, a full phone, an email),
 * Filter by tag (tag names starting with the text, or `#text`), and Bookings & bills (a booking's
 * confirmation code, a bill's `#number` or plain number, a receipt's `R-000123`, each opening its
 * customer). Name, phone and email find active customers; a booking or bill opens its customer as it
 * is now, so one whose profile was merged opens the kept profile. All lookups are exact index reads,
 * run at once. Bookings need the lens's stays and tags its tagsView. Someone with their own list finds
 * the customers it reaches, bills with `money` at their branches, and tags without how many carry them.
 */
export const customerSuggest = deskCustomerQuery({
	capability: 'customers',
	permission: 'any',
	args: { query: v.string() },
	handler: async (ctx, args) => {
		openCustomerSection(ctx.staff, 'directory');
		const lens = await readCustomerLens(ctx, ctx.staff);
		const raw = args.query.trim();
		const empty: { customers: CustomerHit[]; tags: TagHit[]; records: RecordHit[]; moreToday?: true } = { customers: [], tags: [], records: [] };
		if (raw.length < 2 || raw.length > 200) return empty;
		const own = hasOwnList(ctx.staff);
		// Without openAll the search looks only among today's customers, never at everyone and then hides some.
		const today = onlyToday(ctx.staff), reach = reachReader(ctx, ctx.staff);
		const billsShown = !own || lens.money;
		const hashed = raw.startsWith('#');
		const text = hashed ? raw.slice(1).trim() : raw;
		const customers = ctx.db.query('customers');
		const billNumber = /^#?\s*(\d{1,9})$/.exec(raw)?.[1];
		const receiptNumber = /^r-?\s*(\d{1,9})$/i.exec(raw)?.[1];
		const ending = hashed ? null : phoneEndingQuery(raw);
		const fullPhone = !hashed && !ending && looksLikePhone(raw) && raw.replace(/\D/g, '').length >= 7;
		const email = !hashed && raw.includes('@') ? raw.toLowerCase() : null;
		const named = !hashed && /\p{L}/u.test(raw) && !email;
		const code = !hashed && /^[a-z0-9-]{6,40}$/i.test(raw) && /[a-z]/i.test(raw) && /\d/.test(raw) ? raw.toUpperCase() : null;
		const tagKey = lens.tagsView && !billNumber ? tagNameKey(text) : '';

		const [here, byName, byEnding, byPhone, byEmail, bookings, bills, receipts, tags] = await Promise.all([
			today && !hashed ? findToday(ctx, ctx.staff, raw) : null,
			named && !today ? customers.withSearchIndex('search_name', q => q.search('name', raw).eq('archivedAt', undefined)).take(GROUP) : [],
			ending && !today ? customers.withIndex('by_phoneLast4_and_archivedAt', q => q.eq('phoneLast4', ending.slice(-4)).eq('archivedAt', undefined)).order('desc').take(ending.length === 4 ? GROUP : ENDING_READ) : [],
			fullPhone && !today ? Promise.all(phoneLookupDigits(raw).map(form => customers.withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', form).eq('archivedAt', undefined)).take(GROUP))).then(rows => rows.flat()) : [],
			email && !today ? customers.withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', email).eq('archivedAt', undefined)).take(GROUP) : [],
			code && lens.stays ? ctx.db.query('bookings').withIndex('by_confirmationCode', q => q.eq('confirmationCode', code)).take(GROUP) : [],
			billNumber && billsShown ? ctx.db.query('orders').withIndex('by_orderNumber', q => q.eq('orderNumber', Number(billNumber))).take(GROUP) : [],
			receiptNumber && billsShown ? ctx.db.query('orders').withIndex('by_receiptNumber', q => q.eq('receiptNumber', Number(receiptNumber))).take(GROUP) : [],
			// Names starting with the text: the index orders tags by their lower-case key.
			tagKey.length >= (hashed ? 1 : 2) ? ctx.db.query('customerTags').withIndex('by_nameKey', q => q.gte('nameKey', tagKey).lt('nameKey', `${tagKey}\uffff`)).take(GROUP * 4) : [],
		]);

		// One hit per customer, with the strongest reason: an exact contact, then the ending, then the name.
		const found = new Map<Id<'customers'>, { customer: Doc<'customers'>; why: string }>();
		const add = async (rows: Doc<'customers'>[], why: (customer: Doc<'customers'>) => string) => {
			for (const customer of await withoutErasing(ctx, rows, row => row._id)) if (!customer.mergedInto && !found.has(customer._id)) found.set(customer._id, { customer, why: why(customer) });
		};
		await add(byEmail, () => 'email');
		await add(byPhone, () => 'phone number');
		await add(ending ? byEnding.filter(customer => customer.phoneDigits?.endsWith(ending)) : [], customer => `phone ends ${phoneLast4(customer.phoneDigits) ?? ending}`);
		await add(byName, () => 'name');
		if (here) await add(here.customers, () => email ? 'email' : ending ? `phone ends ${ending}` : fullPhone ? 'phone number' : 'name');
		const customerHits = await Promise.all([...found.values()].slice(0, GROUP).map(async ({ customer, why }): Promise<CustomerHit> => ({
			_id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email), tier: (await valueRow(ctx, customer._id))?.tier ?? null, why,
		})));

		// A booking or bill opens its customer as they are now: a merged profile's kept customer.
		const records: RecordHit[] = [];
		const openRecord = async (kind: RecordHit['kind'], key: string, label: string, customerId: Id<'customers'> | undefined, why: string) => {
			if (!customerId || records.length >= GROUP) return;
			const linked = await ctx.db.get(customerId);
			const kept = await keptCustomer(ctx, linked);
			if (!kept || !await reach.customer(kept._id) || !(await withoutErasing(ctx, [kept], row => row._id)).length) return;
			records.push({ kind, key, label, customerId: kept._id, customerName: kept.name, archived: kept.archivedAt !== undefined, why: kept._id === customerId ? why : `${why}, merged into this profile` });
		};
		for (const booking of bookings) await openRecord('booking', booking._id, booking.confirmationCode ?? code ?? '', booking.customerId, `booking ${booking.confirmationCode ?? code}`);
		const mine = (order: Doc<'orders'>) => !own || canAccessCheckoutOrderBranch(ctx.staff, order);
		for (const order of bills.filter(mine)) await openRecord('bill', order._id, `Bill ${formatOrderNumber(order.orderNumber)}`, order.customerId, `bill ${formatOrderNumber(order.orderNumber)}`);
		for (const order of receipts.filter(mine)) if (order.receiptNumber !== undefined) await openRecord('bill', order._id, `Receipt ${formatReceiptNumber(order.receiptNumber)}`, order.customerId, `receipt ${formatReceiptNumber(order.receiptNumber)}`);

		const tagHits = tags.filter(tag => tag.archivedAt === undefined && !tag.mergingInto).slice(0, GROUP)
			.map((tag): TagHit => ({ _id: tag._id, name: tag.name, color: tag.color, ...(own ? {} : { customers: tag.customers }), why: tag.nameKey === tagKey ? 'tag' : 'tag name starts with it' }));
		return { customers: customerHits, tags: tagHits, records, ...(here?.more ? { moreToday: true as const } : {}) };
	},
});

/**
 * One-time fill (deploy step after Customers redesign PR 3): gives every profile the `phoneLast4` its
 * `phoneDigits` implies, 200 profiles a batch, oldest first, scheduling the next batch until the last.
 * Only the search field changes (no revision, so Checkout's reviewed profile stays valid), and a profile
 * already right is left alone, so it is safe to run again from the start or any cursor.
 * `npx convex run --prod pos/customerSearch:writePhoneEndings '{}'`
 */
export const writePhoneEndings = internalMutation({
	args: { cursor: v.optional(v.union(v.string(), v.null())) },
	returns: v.object({ checked: v.number(), written: v.number(), isDone: v.boolean() }),
	handler: async (ctx, { cursor }) => {
		const result = await ctx.db.query('customers').order('asc').paginate({ numItems: FILL_BATCH, cursor: cursor ?? null });
		let written = 0;
		for (const customer of result.page) {
			const last4 = phoneLast4(customer.phoneDigits);
			if (customer.phoneLast4 === last4) continue;
			await ctx.db.patch(customer._id, { phoneLast4: last4 });
			written++;
		}
		if (!result.isDone) await ctx.scheduler.runAfter(0, internal.pos.customerSearch.writePhoneEndings, { cursor: result.continueCursor });
		return { checked: result.page.length, written, isDone: result.isDone };
	},
});
