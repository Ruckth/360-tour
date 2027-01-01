import { MAX_SERVICE_ITEMS, openServiceItems, pendingServiceList, recentServiceContact, sameGuestName, serviceListBooked, serviceListExpired, serviceListPatch, serviceProposalIdentity, type ServiceQuote } from '../shared/serviceChatContact';
import { internal } from '../_generated/api';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { internalQuery } from '../_generated/server';
import { internalMutation } from '../auth/model';
import { cancelAppointmentRecord } from './private/appointmentChanges';
import { appointmentRevision, blockMinutes, serviceMinutes, wasUndone } from '../shared/appointmentWindow';
import { bookingsByPhone } from '../bookings/model';
import { assertChatWriteAllowed } from '../messaging/model';
import { assertSameProposalIdentity } from '../shared/chatWriteGuard';
import { enforceRateLimit } from '../messaging/model';
import { SLOT_CONFLICT, activeServiceStaff, assertAppointmentStart, createAppointmentRecord, openStarts, serviceDayAvailability, serviceRostered, type Slot, type SlotAsk } from './private/serviceSlots';
import { bedsFor } from './private/beds';
import { localDateTimeUtc, localDayRange } from '../shared/schedule';
import { resortLocalParts } from '../shared/time';
import { assertValidIsoDate } from '../shared/validation';
import { applicableIntakeFields, intakeAnswersValidator, type IntakeAnswers } from '../shared/intakeRules';
import { validateAppointmentIntake } from './private/intake';
import { getEffectiveSettings, resolveAppointmentIntake } from '../settings/model';
import { durableToolValidator, withDurableTool } from '../messaging/model';
import { MINUTE, NOT_SCHEDULED } from './private/administration';
import { serviceOptions } from '../shared/serviceOptions';
import { DEFAULT_RANGE_CANCELLATION, rangedPriceValidator, sameRangedPrice } from '../shared/rangedPrice';
import { appointmentHoldExpiresAt, buildServiceRangeOffer, type ServiceRangeOffer } from '../shared/serviceRange';
import { resolveServiceOption } from './private/serviceCatalog';
import { confirmServiceAttendee } from '../pos/model';
import { refuse } from '../shared/refuse';
import { appointmentMoney, guestDepositDue } from './private/appointmentFinance';
import { visitCost, visitReceived } from '../shared/serviceAddOns';
import { canonicalPhone } from '../shared/phone';
import { whatsappUpdates } from '../shared/notifications/types';

type ReadCtx = QueryCtx | MutationCtx;

async function sessionFor(ctx: ReadCtx, sessionId: Id<'conversations'>) {
	const session = await ctx.db.get(sessionId);
	if (!session) refuse('not_found', 'Session not found');
	return session;
}

async function activeService(ctx: ReadCtx, slug: string) {
	const service = await ctx.db.query('services').withIndex('by_slug', (q) => q.eq('slug', slug.trim())).unique();
	if (!service || service.status !== 'active') refuse('refused', 'Service unavailable');
	return service;
}

function chatServiceOption(service: Doc<'services'>, durationMin?: number) {
	const options = serviceOptions(service);
	const requested = durationMin ?? (options.length === 1 ? service.durationMin : undefined);
	const option = options.find(option => option.durationMin === requested);
	if (option) return { option };
	return { needsDuration: true as const, service: service.name, serviceSlug: service.slug, currency: service.currency, options };
}

function firstName(name: string) {
	return name.trim().split(/\s+/)[0];
}

/** The times a guest in a chat gets: Settings can keep those that are short of beds from them. */
const guestAsk = async (ctx: ReadCtx, service: Doc<'services'>, durationMin: number): Promise<SlotAsk> =>
	({ occupyMs: blockMinutes(durationMin, service.bufferMin) * MINUTE, beds: await bedsFor(ctx, service), guest: true });

function nearestTimes(slots: Slot[], start: number) {
	return slots.slice().sort((a, b) => Math.abs(a.start - start) - Math.abs(b.start - start) || a.start - b.start)
		.slice(0, 3).map((slot) => resortLocalParts(slot.start).time);
}

export const checkServiceAvailability = internalQuery({
	args: { serviceSlug: v.string(), durationMin: v.optional(v.number()), date: v.string(), time: v.optional(v.string()) },
	handler: async (ctx, args) => {
		const service = await activeService(ctx, args.serviceSlug);
		const choice = chatServiceOption(service, args.durationMin);
		if (choice.needsDuration) return choice;
		const { option } = choice;
		const intake = await resolveAppointmentIntake(ctx, service);
		const bookingQuestions = intake.fields.filter(field => field.stage === 'booking' && field.audience.includes('chat') && field.visibility === 'standard')
			.map(({ key, label, type, choices, required, condition }) => ({ key, label, type, choices, required, condition }));
		const intakeInfo = bookingQuestions.length ? { bookingQuestions } : {};
		const pricingInfo = option.rangedPrice
			? {
				pricingMode: 'range' as const,
				currency: service.currency,
				minimum: option.rangedPrice.minimum,
				maximum: option.rangedPrice.maximum,
				deposit: option.rangedPrice.deposit,
				dueNow: option.rangedPrice.deposit,
				conditions: option.rangedPrice.conditions,
				cancellationPolicy: option.rangedPrice.cancellationPolicy ?? DEFAULT_RANGE_CANCELLATION,
			}
			: {};
		assertValidIsoDate(args.date, 'Date');
		const staff = await activeServiceStaff(ctx, service);
		const { slots, rostered } = await serviceDayAvailability(ctx, staff, localDayRange(args.date), await guestAsk(ctx, service, option.durationMin));
		const openTimes = slots.map((slot) => resortLocalParts(slot.start).time);
		// Nobody rostered yet is not the same as fully booked.
		if (!slots.length && !rostered) {
			return { service: service.name, date: args.date, ...(args.time === undefined ? {} : { time: args.time, available: false, alternatives: [] }), openTimes, scheduled: false, note: NOT_SCHEDULED, ...pricingInfo, ...intakeInfo };
		}
		if (args.time === undefined) return { service: service.name, date: args.date, openTimes, ...pricingInfo, ...intakeInfo };
		const requested = localDateTimeUtc(args.date, args.time);
		const available = slots.some((slot) => slot.start === requested);
		return {
			service: service.name, date: args.date, time: args.time,
			available,
			openTimes,
			alternatives: available ? [] : nearestTimes(slots, requested), ...pricingInfo, ...intakeInfo
		};
	}
});

type ServiceExtras = {
	staffPreferenceIgnored?: string;
	bookedQuestions?: Array<{ label: string; value: IntakeAnswers[string] }>;
	privateFollowUp?: string;
};

/** The range terms a guest reads for a deposit-priced service, before and after booking. */
function rangeOfferFields(offer: ServiceRangeOffer | undefined) {
	return offer ? {
		pricingMode: 'range' as const,
		minimum: offer.minimum,
		maximum: offer.maximum,
		deposit: offer.deposit,
		dueNow: offer.dueNow,
		conditions: offer.conditions,
		cancellationPolicy: offer.cancellationPolicy,
		offerVersion: offer.version,
	} : {};
}

/** One item as the guest reads it back; the same shape a single-service booking has always returned. */
function itemSummary(quote: ServiceQuote, staff: string, extras: ServiceExtras = {}) {
	const { date, time } = resortLocalParts(quote.start);
	return {
		service: quote.serviceName, date, time, durationMin: quote.durationMin, staff,
		...(extras.staffPreferenceIgnored ? { staffPreferenceIgnored: extras.staffPreferenceIgnored } : {}),
		guestName: quote.guestName, guestPhone: quote.guestPhone, price: quote.price, currency: quote.currency,
		...rangeOfferFields(quote.rangeOffer),
		...(quote.intakeProposalId ? { intakeProposalId: quote.intakeProposalId } : {}),
		...(extras.bookedQuestions?.length ? { bookedQuestions: extras.bookedQuestions } : {}),
		...(extras.privateFollowUp ? { privateFollowUp: extras.privateFollowUp } : {})
	};
}

async function staffLabel(ctx: ReadCtx, staffId: Id<'staff'> | undefined) {
	const person = staffId ? await ctx.db.get(staffId) : null;
	return person ? firstName(person.name) : 'any available therapist/staff';
}

/** Fixed prices add up; range-priced items add their deposit due now instead. */
function listTotals(items: Array<{ price: number; rangeOffer?: { dueNow: number } }>) {
	const fixed = items.filter(item => !item.rangeOffer);
	const ranged = items.filter(item => item.rangeOffer);
	return {
		...(fixed.length ? { total: fixed.reduce((sum, item) => sum + item.price, 0) } : {}),
		...(ranged.length ? { dueNow: ranged.reduce((sum, item) => sum + item.rangeOffer!.dueNow, 0) } : {})
	};
}

function itemIndex(items: ServiceQuote[], item: number | undefined) {
	if (!items.length) refuse('refused', 'No services are waiting for confirmation.');
	if (item === undefined || !Number.isInteger(item) || item < 1 || item > items.length) refuse('refused', `Choose an item number from 1 to ${items.length}.`);
	return item - 1;
}

/** Store the list as the guest will see it and return its summary. One item reads exactly like a single booking. */
async function showList(ctx: MutationCtx, session: Doc<'conversations'>, items: ServiceQuote[], fresh?: { index: number; summary: ReturnType<typeof itemSummary> }) {
	if (new Set(items.map(item => item.currency)).size > 1) refuse('refused', 'Services priced in different currencies must be booked separately.');
	const now = Date.now();
	// One contact for the whole list; every change restarts its validity, because the guest sees the whole list again.
	const guestPhone = items[fresh?.index ?? 0]?.guestPhone;
	const next = items.map(item => ({ ...item, guestPhone: guestPhone ?? item.guestPhone, createdAt: now }));
	await ctx.db.patch(session._id, { bookingFlowAt: now, ...serviceListPatch(session, next) });
	if (!next.length) return { items: [], next: 'The service list is empty; nothing is waiting for confirmation and nothing was booked.' };
	const summaries = await Promise.all(next.map(async (item, index) =>
		index === fresh?.index ? { ...fresh.summary, guestPhone: item.guestPhone } : itemSummary(item, await staffLabel(ctx, item.staffId))));
	if (summaries.length === 1) return summaries[0];
	return {
		items: summaries.map(({ guestPhone, ...summary }, index) => {
			void guestPhone; // Shared by the whole list, shown once.
			return { item: index + 1, ...summary };
		}),
		guestPhone: next[0].guestPhone, currency: next[0].currency, ...listTotals(next)
	};
}

const itemActionValidator = v.union(v.literal('add'), v.literal('change'), v.literal('remove'), v.literal('review'));

export const prepareChatServiceBooking = internalMutation({
	args: { durableTool: v.optional(durableToolValidator),
		sessionId: v.id('conversations'), serviceSlug: v.string(), durationMin: v.optional(v.number()), date: v.string(), time: v.string(),
		guestName: v.string(), guestPhone: v.optional(v.string()), staffPreference: v.optional(v.string()), intakeAnswers: v.optional(intakeAnswersValidator), deadlineAt: v.optional(v.number()),
		action: v.optional(itemActionValidator), item: v.optional(v.number())
	},
	handler: async (ctx, args) => withDurableTool(ctx, args.sessionId, args.durableTool, async () => {
		const session = await sessionFor(ctx, args.sessionId);
		assertChatWriteAllowed(session, args.deadlineAt);
		const validityMinutes = (await getEffectiveSettings(ctx)).bookingRules.chatQuoteValidityMinutes;
		const open = openServiceItems(session);
		// An expired list is abandoned (the prompt no longer shows it), so the next request starts a new one.
		const items = serviceListExpired(open, Date.now(), validityMinutes) ? [] : open;
		const action = args.action ?? 'add';
		// The item this call replaces or removes. A failed change drops it, so it can never be confirmed.
		let target = -1;
		const failed = async () => ctx.db.patch(args.sessionId, serviceListPatch(session, items.filter((_, index) => index !== target), true));
		try {
			if (action === 'change' || action === 'remove') target = itemIndex(items, args.item);
			if (action === 'remove') return await showList(ctx, session, items.filter((_, index) => index !== target));
			if (action === 'review') {
				if (!items.length) refuse('refused', 'No services are waiting for confirmation.');
				return await showList(ctx, session, items);
			}
			if (!args.serviceSlug.trim() || !args.date.trim() || !args.time.trim()) refuse('refused', 'Pass serviceSlug, date and time to add or change a service.');
			const guestName = args.guestName.trim() || session.visitorName?.trim();
			// Preparing the same service for the same guest again replaces it, so a single booking still changes in place.
			if (action === 'add') target = items.findIndex(item => item.serviceSlug === args.serviceSlug.trim() && sameGuestName(item.guestName, guestName));
			if (target < 0 && items.length >= MAX_SERVICE_ITEMS) {
				refuse('refused', `At most ${MAX_SERVICE_ITEMS} services can be booked together. Confirm these first, then book the rest.`);
			}
			const prepared = await prepareQuote(ctx, session, args, items[0]?.guestPhone, validityMinutes);
			if (!prepared.ok) {
				await failed();
				return prepared.result;
			}
			const next = target < 0 ? [...items, prepared.quote] : items.map((item, index) => index === target ? prepared.quote : item);
			return await showList(ctx, session, next, { index: target < 0 ? next.length - 1 : target, summary: prepared.summary });
		} catch (error) {
			// A failed change must not leave the previous list confirmable.
			await failed();
			return { error: error instanceof Error ? error.message : 'Could not prepare the service booking.', alternatives: [] };
		}
	})
});

async function prepareQuote(
	ctx: MutationCtx,
	session: Doc<'conversations'>,
	args: { serviceSlug: string; durationMin?: number; date: string; time: string; guestName: string; guestPhone?: string; staffPreference?: string; intakeAnswers?: IntakeAnswers },
	listPhone: string | undefined,
	validityMinutes: number
) {
	const service = await activeService(ctx, args.serviceSlug);
	const choice = chatServiceOption(service, args.durationMin);
	if (choice.needsDuration) return { ok: false as const, result: choice };
	const { option } = choice;
	const guestName = args.guestName.trim() || session.visitorName?.trim();
	if (!guestName) refuse('refused', 'Ask the guest for their name before preparing the booking.');
	const recent = session.channel !== 'whatsapp' && args.guestPhone === undefined && listPhone === undefined
		? recentServiceContact(session, Date.now(), validityMinutes) : undefined;
	const reusePhone = recent?.guestName === guestName ? recent.guestPhone : undefined;
	// The list shares one contact phone, so a family member's item uses the phone already agreed for the list.
	const guestPhone = (session.channel === 'whatsapp' ? session.visitorPhone : args.guestPhone ?? listPhone ?? reusePhone ?? session.visitorPhone)?.trim();
	if (!guestPhone) refuse('refused', 'Ask the guest for their phone number before preparing the booking.');
	const start = localDateTimeUtc(args.date, args.time);
	if (resortLocalParts(start).date !== args.date || resortLocalParts(start).time !== args.time) {
		refuse('refused', 'Choose a future local date and time in HH:mm format.');
	}
	assertAppointmentStart(start);
	const staff = await activeServiceStaff(ctx, service);
	const requestedName = args.staffPreference?.trim();
	const preferred = requestedName ? staff.find((person) => firstName(person.name).toLowerCase() === requestedName.toLowerCase()) : undefined;
	const { slots, rostered } = await serviceDayAvailability(ctx, preferred ? [preferred] : staff, localDayRange(args.date), await guestAsk(ctx, service, option.durationMin));
	if (!slots.some((slot) => slot.start === start)) {
		if (!slots.length && !rostered) {
			// A preferred therapist can be off even when another therapist is rostered.
			if (!preferred || !(await serviceRostered(ctx, staff.filter(person => person._id !== preferred._id), args.date))) {
				return { ok: false as const, result: { error: NOT_SCHEDULED, alternatives: [] } };
			}
		}
		return { ok: false as const, result: { error: SLOT_CONFLICT, alternatives: nearestTimes(slots, start) } };
	}
	const intake = await resolveAppointmentIntake(ctx, service);
	const answers = validateAppointmentIntake(intake.fields, 'chat', args.intakeAnswers ?? {});
	const bookedQuestions = applicableIntakeFields(intake.fields, 'booking', 'chat', answers)
		.filter(field => answers[field.key] !== undefined)
		.map(field => ({ label: field.label, value: answers[field.key] }));
	const needsPrivateFollowUp = applicableIntakeFields(intake.fields, 'beforeService', 'desk', answers)
		.some(field => field.required && (!field.audience.includes('chat') || field.visibility === 'restricted'));
	const intakeProposalId = intake.fields.length ? crypto.randomUUID() : undefined;
	const rangeOffer = option.rangedPrice
		? buildServiceRangeOffer({
			serviceId: service._id,
			serviceSlug: service.slug,
			serviceName: service.name,
			durationMin: option.durationMin,
			start,
			currency: service.currency,
			rangedPrice: option.rangedPrice,
		})
		: undefined;
	const quote: ServiceQuote = {
		serviceSlug: service.slug, serviceName: service.name, durationMin: option.durationMin, ...(preferred ? { staffId: preferred._id } : {}),
		start, guestName, guestPhone, price: option.price,
		...(option.rangedPrice ? { rangedPrice: option.rangedPrice } : {}),
		...(rangeOffer ? { rangeOffer } : {}),
		currency: service.currency, createdAt: Date.now(),
		intakeRevision: intake.revision, ...(intakeProposalId ? { intakeProposalId } : {}), ...(Object.keys(answers).length ? { intakeAnswers: answers } : {})
	};
	return {
		ok: true as const,
		quote,
		summary: itemSummary(quote, preferred ? firstName(preferred.name) : 'any available therapist/staff', {
			...(requestedName && !preferred ? { staffPreferenceIgnored: `No active ${requestedName} offers this service; any available staff member will be assigned.` } : {}),
			bookedQuestions,
			...(needsPrivateFollowUp ? { privateFollowUp: 'Arrange to provide the remaining details privately with the resort desk before the service.' } : {})
		})
	};
}

/**
 * Spends one service booking from the guest's and the site's hourly budgets (Settings › Booking rules),
 * kept apart from villa bookings. Call it after the appointment is written, in the same mutation and
 * outside any try/catch: a refusal throws, so the appointment, its linked order and hold-expiry job roll
 * back with the budget, and a slot that was just taken spends nothing.
 */
export async function spendServiceBookingBudget(ctx: MutationCtx, guestPhone: string) {
	const HOUR = 60 * MINUTE;
	const { guestBookingsPerHour, siteBookingsPerHour } = (await getEffectiveSettings(ctx)).bookingRules;
	await enforceRateLimit(ctx, `service-booking-phone:${canonicalPhone(guestPhone) ?? guestPhone.trim()}`, guestBookingsPerHour, HOUR);
	await enforceRateLimit(ctx, 'service-booking:global', siteBookingsPerHour, HOUR);
}

/** What the guest is told about one booked appointment, on first confirmation and on a repeated yes. */
async function appointmentResult(ctx: ReadCtx, quote: ServiceQuote, appointment: Doc<'appointments'>, alreadyConfirmed: boolean) {
	return {
		appointmentId: appointment._id, confirmationCode: appointment.confirmationCode,
		accessToken: appointment.accessToken,
		paymentRequired: Boolean(appointment.rangeOffer),
		depositPaid: appointment.amountPaid > 0,
		...rangeOfferFields(appointment.rangeOffer),
		service: quote.serviceName, durationMin: quote.durationMin ?? serviceMinutes(appointment), price: visitCost(appointment), currency: appointment.currency, ...resortLocalParts(appointment.start),
		staff: firstName((await ctx.db.get(appointment.staffId))?.name ?? 'Staff'), alreadyConfirmed
	};
}

type AppointmentResult = Awaited<ReturnType<typeof appointmentResult>>;

function confirmedList(quotes: ServiceQuote[], results: AppointmentResult[], alreadyConfirmed: boolean) {
	const fixed = results.filter(result => !result.paymentRequired);
	const unpaid = results.filter(result => result.paymentRequired && !result.depositPaid);
	return {
		items: results.map((result, index) => ({ item: index + 1, guestName: quotes[index].guestName, ...result })),
		currency: results[0].currency,
		...(fixed.length ? { total: fixed.reduce((sum, result) => sum + result.price, 0) } : {}),
		...(unpaid.length ? { dueNow: unpaid.reduce((sum, result) => sum + (result.dueNow ?? 0), 0) } : {}),
		alreadyConfirmed
	};
}

function itemConflict(error: unknown): { item: number; alternatives: string[] } | null {
	if (!(error instanceof ConvexError)) return null;
	let data: unknown = error.data;
	if (typeof data === 'string') {
		try { data = JSON.parse(data); } catch { return null; }
	}
	if (!data || typeof data !== 'object' || !('code' in data) || data.code !== 'service_item_conflict' || !('item' in data) || typeof data.item !== 'number') return null;
	const alternatives = 'alternatives' in data && Array.isArray(data.alternatives) ? data.alternatives.filter((time): time is string => typeof time === 'string') : [];
	return { item: data.item, alternatives };
}

const appointmentSourceValidator = v.union(v.literal('web'), v.literal('whatsapp'), v.literal('messenger'), v.literal('line'), v.literal('instagram'), v.literal('admin'));

const chatAppointmentInputValidator = v.object({
	serviceId: v.id('services'), durationMin: v.number(), expectedPrice: v.number(), expectedRange: v.union(rangedPriceValidator, v.null()),
	/** `staffId`: only when the guest asked for somebody (`staffPreference`), so it is kept as that too. */
	start: v.number(), staffId: v.optional(v.id('staff')), guestName: v.string(), guestPhone: v.string(), guestEmail: v.optional(v.string()),
	contactOnlyChatQuote: v.optional(v.boolean()), intakeRevision: v.optional(v.string()), intakeAnswers: v.optional(intakeAnswersValidator),
	attendeeId: v.optional(v.id('customers')), bookingId: v.optional(v.id('bookings')), chatSessionId: v.id('conversations'), source: appointmentSourceValidator,
	whatsappUpdates: v.optional(whatsappUpdates)
});

/**
 * Books a confirmed list inside a sub-transaction. Each item's staff check reads the appointments created
 * for the items booked before it, so overlapping items get different staff. A conflict on any item throws,
 * which rolls back every appointment, order, scheduled hold and counter this call wrote.
 */
export const createChatServiceAppointments = internalMutation({
	args: { inputs: v.array(chatAppointmentInputValidator) },
	handler: async (ctx, { inputs }) => {
		// Book the items with the fewest qualified staff first (a preferred person, or a service few people
		// offer), so an item anyone can take does not take the only person another overlapping item needs.
		const plans = await Promise.all(inputs.map(async (input, index) => {
			const service = await ctx.db.get(input.serviceId);
			return { input, index, service, staff: service ? await activeServiceStaff(ctx, service, input.staffId) : [] };
		}));
		plans.sort((a, b) => a.staff.length - b.staff.length || a.index - b.index);
		const appointmentIds: Id<'appointments'>[] = [];
		for (const { input, index, service, staff } of plans) {
			try {
				appointmentIds[index] = (await createAppointmentRecord(ctx, { ...input, askedStaffId: input.staffId })).appointmentId;
			} catch (error) {
				if (!(error instanceof Error) || error.message !== SLOT_CONFLICT) throw error;
				// Alternatives account for the items booked before this one, which roll back with this refusal.
				const slots = service ? await openStarts(ctx, staff, resortLocalParts(input.start).date, await guestAsk(ctx, service, input.durationMin)) : [];
				refuse('service_item_conflict', SLOT_CONFLICT, { item: index, alternatives: nearestTimes(slots, input.start) });
			}
			// Each appointment spends one booking. Outside the try/catch: a refusal rolls back the whole list.
			await spendServiceBookingBudget(ctx, input.guestPhone);
		}
		return appointmentIds;
	}
});

export const confirmChatServiceBooking = internalMutation({
	args: { durableTool: v.optional(durableToolValidator), sessionId: v.id('conversations'), deadlineAt: v.optional(v.number()), expectedProposal: v.optional(v.string()) },
	handler: async (ctx, args) => withDurableTool(ctx, args.sessionId, args.durableTool, async (event) => {
		const session = await sessionFor(ctx, args.sessionId);
		assertChatWriteAllowed(session, args.deadlineAt);
		assertSameProposalIdentity(serviceProposalIdentity(session), args.expectedProposal);
		const list = pendingServiceList(session);
		if (!list) refuse('refused', 'No prepared service booking. Call prepare_service_booking first.');
		const { items } = list;
		const single = items.length === 1;
		if (serviceListBooked(items)) {
			const existing = await Promise.all(items.map(item => item.appointmentId ? ctx.db.get(item.appointmentId) : null));
			if (existing.some(row => !row || row.status === 'cancelled')) {
				refuse('refused', single ? 'That appointment has been cancelled. Prepare a new booking if the guest requests one.' : 'One of these appointments has been cancelled. Prepare a new booking if the guest requests one.');
			}
			const results = await Promise.all(items.map((item, index) => appointmentResult(ctx, item, existing[index]!, true)));
			return single ? results[0] : confirmedList(items, results, true);
		}
		if (list.reviewRequired) {
			refuse('refused', 'The service list changed after the guest last saw it. Call prepare_service_booking with action "review", read the list back and ask for yes again.');
		}
		if (serviceListExpired(items, Date.now(), (await getEffectiveSettings(ctx)).bookingRules.chatQuoteValidityMinutes)) {
			refuse('refused', 'The prepared service booking expired. Call prepare_service_booking again.');
		}
		const plans = [];
		for (const [index, quote] of items.entries()) {
			const service = await activeService(ctx, quote.serviceSlug);
			const stale = { error: 'The service details changed. Call prepare_service_booking again.', alternatives: [], ...(single ? {} : { failedItem: index + 1, service: quote.serviceName, guestName: quote.guestName }) };
			let option;
			try {
				option = resolveServiceOption(service, quote.durationMin);
			} catch (error) {
				if (!(error instanceof ConvexError)) throw error;
				return stale;
			}
			if (option.price !== quote.price || service.currency !== quote.currency || !sameRangedPrice(option.rangedPrice, quote.rangedPrice)) return stale;
			if (option.rangedPrice) {
				const freshOffer = buildServiceRangeOffer({
					serviceId: service._id,
					serviceSlug: service.slug,
					serviceName: service.name,
					durationMin: option.durationMin,
					start: quote.start,
					currency: service.currency,
					rangedPrice: option.rangedPrice,
				});
				if (quote.rangeOffer?.version !== freshOffer.version) return stale;
			}
			const intake = await resolveAppointmentIntake(ctx, service);
			if (quote.intakeRevision === undefined ? intake.fields.length > 0 : intake.revision !== quote.intakeRevision) return stale;
			plans.push({ quote, service, option });
		}
		// Only the provider's verified sender number can establish a stay link. The list shares one phone.
		const verifiedPhone = session.channel === 'whatsapp' ? session.visitorPhone : undefined;
		const stays = verifiedPhone && verifiedPhone.trim() === items[0].guestPhone ? await bookingsByPhone(ctx, verifiedPhone, 100) : [];
		const attendee = args.expectedProposal && session.channel === 'web' && event?.channel === 'web'
			&& event.admittedAt !== undefined && items.every(item => item.createdAt <= event.admittedAt!)
			? await confirmServiceAttendee(ctx, event.serviceAttendee)
			: null;
		const inputs = plans.map(({ quote, service, option }) => {
			const date = resortLocalParts(quote.start).date;
			// Link only a stay that covers the service date (arrival and departure days included).
			const stay = stays.filter((booking) => booking.status !== 'cancelled' && booking.checkIn <= date && booking.checkOut >= date)
				.sort((a, b) => a.checkIn.localeCompare(b.checkIn))[0];
			// In a family list, "this is for me" belongs only to the items booked under the chat contact's own name.
			return {
				serviceId: service._id, durationMin: option.durationMin, expectedPrice: quote.price, expectedRange: quote.rangedPrice ?? null, start: quote.start,
				...(quote.staffId ? { staffId: quote.staffId } : {}),
				guestName: quote.guestName, guestPhone: quote.guestPhone,
				...(quote.intakeRevision === undefined
					? { contactOnlyChatQuote: true }
					: { intakeRevision: quote.intakeRevision, ...(quote.intakeAnswers ? { intakeAnswers: quote.intakeAnswers } : {}) }),
				...(session.visitorEmail ? { guestEmail: session.visitorEmail } : {}),
				...(attendee && (single || sameGuestName(quote.guestName, session.visitorName)) ? { attendeeId: attendee.customerId } : {}),
				...(stay ? { bookingId: stay._id } : {}), chatSessionId: args.sessionId,
				...(session.serviceWhatsapp ? { whatsappUpdates: session.serviceWhatsapp } : {}),
				source: session.channel === 'facebook' ? 'messenger' as const : session.channel === 'email' || session.channel === 'sms' ? 'admin' as const : session.channel
			};
		});
		let appointmentIds: Id<'appointments'>[];
		try {
			appointmentIds = await ctx.runMutation(internal.services.serviceBookings.createChatServiceAppointments, { inputs });
		} catch (error) {
			const conflict = itemConflict(error);
			if (!conflict) throw error;
			const failed = items[conflict.item];
			// Nothing was booked; only the failed item needs a new time.
			return { error: SLOT_CONFLICT, alternatives: conflict.alternatives, ...(single ? {} : { failedItem: conflict.item + 1, service: failed.serviceName, guestName: failed.guestName, nothingBooked: true }) };
		}
		const booked = items.map((quote, index) => ({ ...quote, appointmentId: appointmentIds[index] }));
		await ctx.db.patch(args.sessionId, {
			...serviceListPatch(session, booked),
			confirmedServiceContact: { guestName: items[0].guestName, guestPhone: items[0].guestPhone, createdAt: items[0].createdAt },
		});
		const results = await Promise.all(booked.map(async (quote) => appointmentResult(ctx, quote, (await ctx.db.get(quote.appointmentId))!, false)));
		return single ? results[0] : confirmedList(items, results, false);
	})
});

async function guestAppointments(ctx: ReadCtx, session: Doc<'conversations'>) {
	const fromChat = await ctx.db.query('appointments').withIndex('by_chatSession', (q) => q.eq('chatSessionId', session._id)).order('desc').take(20);
	const phone = session.channel === 'whatsapp' ? session.visitorPhone?.trim() : undefined;
	const byPhone = phone
		? await ctx.db.query('appointments').withIndex('by_guestPhone', (q) => q.eq('guestPhone', phone)).order('desc').take(20)
		: [];
	return [...new Map([...fromChat, ...byPhone].map((row) => [row._id, row])).values()].filter((row) => !wasUndone(row));
}

export const listChatGuestServiceBookings = internalQuery({
	args: { sessionId: v.id('conversations') },
	handler: async (ctx, args) => {
		// eslint-disable-next-line convex-queries/no-clock -- money: what is owed ends with the hold; read once for each answer in the chat
		const now = Date.now();
		const appointments = (await guestAppointments(ctx, await sessionFor(ctx, args.sessionId)))
			.filter((row) => row.start > now).sort((a, b) => a.start - b.start).slice(0, 10);
		return await Promise.all(appointments.map(async (row) => {
			const payable = Boolean(
				row.rangeOffer && row.status === 'booked' && row.paymentStatus === 'unpaid' && !row.coverage
				&& ((row.amountPaid === 0 && !row.rangeFinal && now < appointmentHoldExpiresAt(row))
					|| (row.rangeFinal && row.price > row.amountPaid - row.amountRefunded))
			);
			const money = appointmentMoney(row);
			const received = visitReceived(row);
			return {
				appointmentId: row._id,
				amountPaid: received.net,
				amountOwed: money.owed || await guestDepositDue(ctx, row, now),
				...(received.refunded > 0 ? { amountRefunded: received.refunded } : {}),
				...(money.pendingFinalPrice ? { priceNotFinal: true } : {}),
				currency: row.currency,
				...(payable ? { accessToken: row.accessToken } : {}),
				reference: row.confirmationCode, service: (await ctx.db.get(row.serviceId))?.name ?? 'Unknown service',
				date: resortLocalParts(row.start).date, time: resortLocalParts(row.start).time, status: row.status,
				...(row.rangeOffer ? { paymentStatus: row.paymentStatus, depositPaid: row.amountPaid > 0 } : {}),
			};
		}));
	}
});

export const cancelChatServiceBooking = internalMutation({
	args: { durableTool: v.optional(durableToolValidator), sessionId: v.id('conversations'), reference: v.string(), turnStartedAt: v.number(), deadlineAt: v.optional(v.number()) },
	handler: async (ctx, args) => withDurableTool(ctx, args.sessionId, args.durableTool, async () => {
		const session = await sessionFor(ctx, args.sessionId);
		assertChatWriteAllowed(session, args.deadlineAt);
		const appointment = (await guestAppointments(ctx, session)).find((row) => row.confirmationCode.toUpperCase() === args.reference.trim().toUpperCase());
		if (!appointment) refuse('refused', 'No service booking with that reference was found for this guest.');
		if (appointment.status === 'cancelled') return { state: 'already_cancelled' as const, reference: appointment.confirmationCode };
		if (appointment.status !== 'booked' || appointment.start <= Date.now()) refuse('refused', 'Only future booked services can be cancelled in chat.');
		if (appointment.paymentStatus === 'paid' || appointment.amountPaid > 0) refuse('refused', 'Paid services and appointments with a deposit cannot be cancelled in chat; offer to connect the guest with the host.');
		const summary = {
			reference: appointment.confirmationCode,
			service: (await ctx.db.get(appointment.serviceId))?.name ?? 'Unknown service',
			date: resortLocalParts(appointment.start).date, time: resortLocalParts(appointment.start).time
		};
		const pending = session.pendingServiceCancellation;
		if (pending?.appointmentId !== appointment._id || pending.expectedRevision !== appointmentRevision(appointment) || pending.createdAt >= args.turnStartedAt || Date.now() - pending.createdAt >= (await getEffectiveSettings(ctx)).bookingRules.chatQuoteValidityMinutes * 60_000) {
			await ctx.db.patch(args.sessionId, {
				bookingFlowAt: Date.now(), pendingServiceCancellation: { appointmentId: appointment._id, expectedRevision: appointmentRevision(appointment), createdAt: Date.now() }
			});
			return { state: 'needs_confirmation' as const, ...summary };
		}
		await cancelAppointmentRecord(ctx, appointment, { actor: 'guest' });
		await ctx.db.patch(args.sessionId, { pendingServiceCancellation: undefined });
		return { state: 'cancelled' as const, ...summary };
	})
});
