import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { authenticatedMutation, authenticatedQuery, staffQuery } from '../auth/model';
import { storedConsentSource, consentChannel } from '../shared/customerConsent';
import { addDays } from '../shared/dates';
import {
	DELETION_RESPONSE_DAYS, DELETION_TASK_TITLE, DELETION_WORDING_VERSION, GUEST_EXPORT_FORMAT, GUEST_EXPORT_PAGE, GUEST_EXPORT_PARTS,
	guestExportPart, heldCategory, stayPreferencesView, type GuestExportPart,
} from '../shared/guestProfileOptions';
import { pointsEntryKind } from '../shared/loyalty';
import { roundMoney } from '../shared/orderMath';
import { stayMoney } from '../shared/stayMoney';
import { resortTodayIso } from '../shared/time';
import { requireCustomerSection } from './private/customerAccess';
import { syncChase } from './private/followUpModel';
import { canSeeGuestStay, guestActor, guestOwners, guestPointsSource, linkedGuest, requireLinkedGuest, type LinkedGuest } from './private/guestSession';
import { readPreferences } from './private/guestPreferences';
import { appendRecordHistory } from '../audit/model';
import { heldRecords } from '../visits/model';

/**
 * The signed-in guest's personal data: a complete download of what their account holds, and a
 * request to delete it that becomes a staff follow-up in To chase.
 *
 * Export: `exportSummary` (profile, preferences, requests, and which parts to page) plus
 * `exportPage` for each part, paged until done, so the file is complete rather than capped. It is
 * the account's own data: stays and services on the guest's record and records merged into it,
 * points, consent choices. Staff notes, staff names, finance scores, payment provider details and
 * other guests' details are never included; the resort's operational records (payments ledger,
 * service notes) are available on request and the file says so.
 */

// ---------------------------------------------------------------- export

const profileView = v.object({
	name: v.string(), email: v.string(), phone: v.union(v.string(), v.null()), birthday: v.union(v.string(), v.null()), anniversary: v.union(v.string(), v.null()),
	guestSince: v.number(), linkedAt: v.number(),
});
const requestView = v.object({
	kind: v.literal('deletion'), status: v.union(v.literal('received'), v.literal('handled')),
	requestedAt: v.number(), respondBy: v.string(), handledAt: v.union(v.number(), v.null()),
});
type RequestView = Infer<typeof requestView>;

const stayRow = v.object({
	reference: v.union(v.string(), v.null()), villa: v.string(), checkIn: v.string(), checkOut: v.string(), nights: v.number(), guests: v.number(),
	status: v.string(), bookedAt: v.number(),
	currency: v.string(), total: v.number(), paid: v.number(), refunded: v.number(), owed: v.number(),
});
const serviceRow = v.object({
	reference: v.string(), service: v.string(), start: v.number(), end: v.number(), status: v.string(),
	currency: v.string(), price: v.number(), paid: v.number(), refunded: v.number(),
});
const pointsRow = v.object({ kind: pointsEntryKind, points: v.number(), at: v.number(), businessDate: v.string(), label: v.string() });
const consentRow = v.object({ channel: consentChannel, granted: v.boolean(), at: v.number(), source: storedConsentSource, wording: v.string() });

/** Kept record first, then merged records: stays and services stay on the record they were made on. */
async function ownerIds(ctx: QueryCtx, guest: LinkedGuest) {
	const { owners, partial } = await guestOwners(ctx, guest.customer);
	return { ids: owners.map(owner => owner._id), partial };
}

/** Parts read from every owner record; the others live on the kept record only (merges re-point them). */
const PER_OWNER: ReadonlySet<GuestExportPart> = new Set(['stays', 'services']);

export const exportSummary = authenticatedQuery({
	args: {},
	returns: v.union(v.null(), v.object({
		format: v.literal(GUEST_EXPORT_FORMAT), generatedAt: v.number(),
		profile: profileView, preferences: stayPreferencesView, requests: v.array(requestView),
		parts: v.array(guestExportPart), owners: v.number(),
		/** False when more merged records exist than one export reads: the file says to ask the resort for the rest. */
		complete: v.boolean(),
		/** What the resort's visit records hold, by kind; absent when there are none. */
		held: v.optional(v.array(v.object({ category: heldCategory, count: v.optional(v.number()), more: v.boolean() }))),
	})),
	handler: async ctx => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const { ids, partial } = await ownerIds(ctx, guest);
		const { customer } = guest;
		const held = await heldRecords(ctx, ids);
		return {
			...(held.length ? { held } : {}),
			// eslint-disable-next-line convex-queries/no-clock -- the time printed on a copy of the guest's data; read once for each download
			format: GUEST_EXPORT_FORMAT, generatedAt: Date.now(),
			profile: {
				name: customer.name, email: guest.email, phone: customer.phone ?? null, birthday: customer.birthday ?? null, anniversary: customer.anniversary ?? null,
				guestSince: customer.createdAt, linkedAt: guest.binding.linkedAt,
			},
			preferences: (await readPreferences(ctx, customer._id)).preferences,
			requests: await readRequests(ctx, ids),
			parts: [...GUEST_EXPORT_PARTS], owners: ids.length, complete: !partial,
		};
	},
});

const pageResult = v.object({
	part: guestExportPart,
	stays: v.array(stayRow), services: v.array(serviceRow), points: v.array(pointsRow), consents: v.array(consentRow),
	/** Where to read next for this part (null: the part is complete). */
	next: v.union(v.null(), v.object({ owner: v.number(), cursor: v.union(v.string(), v.null()) })),
});

/** One page of one export part, from one owner record. Start each part at `{ owner: 0, cursor: null }`. */
export const exportPage = authenticatedQuery({
	args: { part: guestExportPart, owner: v.number(), cursor: v.union(v.string(), v.null()) },
	returns: v.union(v.null(), pageResult),
	handler: async (ctx, args) => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const { owners } = await guestOwners(ctx, guest.customer);
		const limit = PER_OWNER.has(args.part) ? owners.length : 1;
		if (!Number.isInteger(args.owner) || args.owner < 0 || args.owner >= limit) throw new ConvexError({ code: 'INVALID_PAGE', message: 'Start the download again.' });
		const owner = owners[args.owner]!;
		const ownerId = owner._id;
		const opts = { numItems: GUEST_EXPORT_PAGE, cursor: args.cursor };
		const out: Infer<typeof pageResult> = { part: args.part, stays: [], services: [], points: [], consents: [], next: null };
		let page: { isDone: boolean; continueCursor: string };
		switch (args.part) {
			case 'stays': {
				const result = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', ownerId)).order('desc').paginate(opts);
				const names = new Map<Id<'properties'>, string>();
				for (const stay of result.page) {
					if (!canSeeGuestStay(stay, owner, guest)) continue;
					if (!names.has(stay.propertyId)) names.set(stay.propertyId, (await ctx.db.get(stay.propertyId))?.name ?? 'Villa');
					out.stays.push(stayExport(stay, names.get(stay.propertyId)!));
				}
				page = result;
				break;
			}
			case 'services': {
				const result = await ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', ownerId)).order('desc').paginate(opts);
				out.services = result.page.map(serviceExport);
				page = result;
				break;
			}
			case 'points': {
				const result = await ctx.db.query('pointsEntries').withIndex('by_customerId_and_at', q => q.eq('customerId', ownerId)).order('desc').paginate(opts);
				out.points = await Promise.all(result.page.map(async entry => {
					const { label } = await guestPointsSource(ctx, entry, guest);
					return { kind: entry.kind, points: entry.points, at: entry.at, businessDate: entry.businessDate, label };
				}));
				page = result;
				break;
			}
			case 'consents': {
				// Staff names (`by`, `byName`) are left out: the guest sees how and when, not who.
				const result = await ctx.db.query('customerConsents').withIndex('by_customerId_and_at', q => q.eq('customerId', ownerId)).order('desc').paginate(opts);
				out.consents = result.page.map(event => ({ channel: event.channel, granted: event.granted, at: event.at, source: event.source, wording: event.wording }));
				page = result;
				break;
			}
		}
		if (!page.isDone) out.next = { owner: args.owner, cursor: page.continueCursor };
		else if (args.owner + 1 < limit) out.next = { owner: args.owner + 1, cursor: null };
		return out;
	},
});

function stayExport(stay: Doc<'bookings'>, villa: string): Infer<typeof stayRow> {
	const money = stayMoney(stay);
	return {
		reference: stay.confirmationCode ?? null, villa, checkIn: stay.checkIn, checkOut: stay.checkOut, nights: stay.nights, guests: stay.guests,
		status: stay.status, bookedAt: stay.createdAt,
		currency: money.currency, total: money.total, paid: money.net, refunded: money.refunded, owed: money.owed,
	};
}

function serviceExport(appointment: Doc<'appointments'>): Infer<typeof serviceRow> {
	return {
		reference: appointment.confirmationCode, service: appointment.serviceNameSnapshot, start: appointment.start, end: appointment.end, status: appointment.status,
		currency: appointment.currency, price: appointment.price, paid: roundMoney(appointment.amountPaid - appointment.amountRefunded), refunded: appointment.amountRefunded,
	};
}

// ---------------------------------------------------------------- deletion requests

const REQUEST_READS = 10;

async function requestState(ctx: QueryCtx, row: Doc<'guestDataRequests'>): Promise<RequestView> {
	const task = await ctx.db.get(row.followUpId);
	// The staff task is the request's state: done (or gone) means the resort handled it.
	const handled = !task || task.status === 'done';
	return { kind: row.kind, status: handled ? 'handled' : 'received', requestedAt: row.requestedAt, respondBy: row.respondBy, handledAt: handled ? task?.doneAt ?? null : null };
}

/** Requests on the guest's records, newest first. */
async function readRequests(ctx: QueryCtx, customerIds: Id<'customers'>[]) {
	const rows: Doc<'guestDataRequests'>[] = [];
	for (const customerId of customerIds) {
		rows.push(...await ctx.db.query('guestDataRequests').withIndex('by_customerId_and_requestedAt', q => q.eq('customerId', customerId)).order('desc').take(REQUEST_READS));
	}
	rows.sort((a, b) => b.requestedAt - a.requestedAt);
	return Promise.all(rows.slice(0, REQUEST_READS).map(row => requestState(ctx, row)));
}

/** The guest's latest deletion request and its state; null when there is none (or the account is not linked). */
export const deletionRequest = authenticatedQuery({
	args: {},
	returns: v.union(v.null(), requestView),
	handler: async ctx => {
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const [latest] = await readRequests(ctx, (await ownerIds(ctx, guest)).ids);
		return latest ?? null;
	},
});

/** "3 Jan 2027", for the staff task title (resort dates are plain calendar dates). */
function taskDate(date: string) {
	const [year, month, day] = date.split('-').map(Number);
	const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	return `${day} ${months[(month ?? 1) - 1]} ${year}`;
}

/**
 * The guest asks the resort to delete their account data, after confirming the wording. Opens one
 * manual follow-up due today (reply by the response deadline) in To chase. Idempotent: while a
 * request is still open, a repeat returns it instead of opening another task. It deletes nothing by
 * itself and never cancels a booking; staff handle it and close the task, which the guest then sees.
 */
export const requestDeletion = authenticatedMutation({
	args: { confirmation: v.string() },
	returns: v.object({ state: v.union(v.literal('requested'), v.literal('already_requested')), request: requestView }),
	handler: async (ctx, args) => {
		const guest = await requireLinkedGuest(ctx);
		if (args.confirmation !== DELETION_WORDING_VERSION) throw new ConvexError({ code: 'WORDING_CHANGED', message: 'The wording changed. Read it again and confirm.' });
		const { ids } = await ownerIds(ctx, guest);
		const open = (await readRequests(ctx, ids)).find(request => request.status === 'received');
		if (open) return { state: 'already_requested' as const, request: open };

		const customerId = guest.customer._id;
		const now = Date.now();
		const today = resortTodayIso(now);
		const respondBy = addDays(today, DELETION_RESPONSE_DAYS);
		const actor = guestActor(guest);
		const title = `${DELETION_TASK_TITLE} · reply by ${taskDate(respondBy)}`;
		// A legal request is recorded even when the customer has many open follow-ups.
		const followUpId = await ctx.db.insert('followUps', {
			customerId, kind: 'manual', title, sourceKey: `guest-deletion:${customerId}:${now}`,
			status: 'open', due: today, openDue: today, revision: 0, createdAt: now, createdBy: actor,
		});
		await appendRecordHistory(ctx, {
			entityType: 'customerFollowUp', entityId: followUpId, actor, kind: 'created', reason: 'Guest account request',
			after: { title, due: today, ownerEmail: null, customerId, request: 'deletion', respondBy },
		});
		const requestId = await ctx.db.insert('guestDataRequests', {
			customerId, kind: 'deletion', tokenIdentifier: guest.tokenIdentifier, followUpId, wording: args.confirmation, requestedAt: now, respondBy,
		});
		await appendRecordHistory(ctx, {
			entityType: 'customerDataRequest', entityId: requestId, actor, kind: 'created', reason: 'Guest account',
			after: { kind: 'deletion', customerId, respondBy, wording: args.confirmation },
		});
		await syncChase(ctx, customerId);
		return { state: 'requested' as const, request: { kind: 'deletion' as const, status: 'received' as const, requestedAt: now, respondBy, handledAt: null } };
	},
});

/** The customer's data requests on the staff profile (company-wide Customers staff), newest first. */
export const requestsForCustomer = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	returns: v.array(requestView),
	handler: async (ctx, { customerId }) => {
		requireCustomerSection(ctx.staff, 'directory');
		const customer = await ctx.db.get(customerId);
		if (!customer) return [];
		const { owners } = await guestOwners(ctx, customer);
		return readRequests(ctx, owners.map(owner => owner._id));
	},
});
