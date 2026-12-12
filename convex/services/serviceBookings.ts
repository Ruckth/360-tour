import { recentServiceContact, retainedServiceContact } from '../shared/serviceChatContact';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { internalMutation, internalQuery } from '../_generated/server';
import { cancelAppointmentRecord } from './private/appointmentChanges';
import { appointmentRevision } from '../shared/appointmentWindow';
import { bookingsByPhone } from '../bookings/model';
import { assertChatWriteAllowed } from '../messaging/model';
import { assertSameProposal } from '../shared/chatWriteGuard';
import { enforceRateLimit } from '../messaging/model';
import { SLOT_CONFLICT, activeServiceStaff, assertAppointmentStart, createAppointmentRecord, openStarts, serviceDayAvailability, serviceRostered, type Slot } from './private/serviceSlots';
import { localDateTimeUtc, localDayRange } from '../shared/schedule';
import { resortLocalParts } from '../shared/time';
import { assertValidIsoDate } from '../shared/validation';
import { applicableIntakeFields, intakeAnswersValidator, type IntakeAnswers } from '../shared/intakeRules';
import { validateAppointmentIntake } from './private/intake';
import { getEffectiveSettings, resolveAppointmentIntake } from '../settings/model';
import { durableToolValidator, withDurableTool } from '../messaging/model';
import { MINUTE, NOT_SCHEDULED } from './private/administration';
import { serviceOptions } from '../shared/serviceOptions';
import { DEFAULT_RANGE_CANCELLATION, sameRangedPrice } from '../shared/rangedPrice';
import { appointmentHoldExpiresAt, buildServiceRangeOffer } from '../shared/serviceRange';
import { resolveServiceOption } from './private/serviceCatalog';
import { confirmServiceAttendee } from '../pos/model';
import { refuse } from '../shared/refuse';
import { canonicalPhone } from '../shared/phone';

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
		const { slots, rostered } = await serviceDayAvailability(ctx, staff, localDayRange(args.date), (option.durationMin + service.bufferMin) * MINUTE);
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

export const prepareChatServiceBooking = internalMutation({
	args: { durableTool: v.optional(durableToolValidator),
		sessionId: v.id('conversations'), serviceSlug: v.string(), durationMin: v.optional(v.number()), date: v.string(), time: v.string(),
		guestName: v.string(), guestPhone: v.optional(v.string()), staffPreference: v.optional(v.string()), intakeAnswers: v.optional(intakeAnswersValidator), deadlineAt: v.optional(v.number())
	},
	handler: async (ctx, args) => withDurableTool(ctx, args.sessionId, args.durableTool, async () => {
		const session = await sessionFor(ctx, args.sessionId);
		assertChatWriteAllowed(session, args.deadlineAt);
		try {
			return await prepareQuote(ctx, session, args);
		} catch (error) {
			// A failed change must not leave the previous quote confirmable.
			await ctx.db.patch(args.sessionId, { pendingServiceQuote: undefined, confirmedServiceContact: retainedServiceContact(session) });
			return { error: error instanceof Error ? error.message : 'Could not prepare the service booking.', alternatives: [] };
		}
	})
});

async function prepareQuote(
	ctx: MutationCtx,
	session: Doc<'conversations'>,
	args: { sessionId: Id<'conversations'>; serviceSlug: string; durationMin?: number; date: string; time: string; guestName: string; guestPhone?: string; staffPreference?: string; intakeAnswers?: IntakeAnswers }
) {
	const service = await activeService(ctx, args.serviceSlug);
	const choice = chatServiceOption(service, args.durationMin);
	if (choice.needsDuration) {
		await ctx.db.patch(args.sessionId, { pendingServiceQuote: undefined, confirmedServiceContact: retainedServiceContact(session) });
		return choice;
	}
	const { option } = choice;
	const guestName = args.guestName.trim() || session.visitorName?.trim();
	if (!guestName) refuse('refused', 'Ask the guest for their name before preparing the booking.');
	const recent = session.channel !== 'whatsapp' && args.guestPhone === undefined &&
		(session.confirmedServiceContact || session.pendingServiceQuote?.appointmentId)
		? recentServiceContact(session, Date.now(), (await getEffectiveSettings(ctx)).bookingRules.chatQuoteValidityMinutes) : undefined;
	const reusePhone = recent?.guestName === guestName ? recent.guestPhone : undefined;
	const guestPhone = (session.channel === 'whatsapp' ? session.visitorPhone : args.guestPhone ?? reusePhone ?? session.visitorPhone)?.trim();
	if (!guestPhone) refuse('refused', 'Ask the guest for their phone number before preparing the booking.');
	const start = localDateTimeUtc(args.date, args.time);
	if (resortLocalParts(start).date !== args.date || resortLocalParts(start).time !== args.time) {
		refuse('refused', 'Choose a future local date and time in HH:mm format.');
	}
	assertAppointmentStart(start);
	const staff = await activeServiceStaff(ctx, service);
	const requestedName = args.staffPreference?.trim();
	const preferred = requestedName ? staff.find((person) => firstName(person.name).toLowerCase() === requestedName.toLowerCase()) : undefined;
	const { slots, rostered } = await serviceDayAvailability(ctx, preferred ? [preferred] : staff, localDayRange(args.date), (option.durationMin + service.bufferMin) * MINUTE);
	if (!slots.some((slot) => slot.start === start)) {
		await ctx.db.patch(args.sessionId, { pendingServiceQuote: undefined, confirmedServiceContact: retainedServiceContact(session) });
		if (!slots.length && !rostered) {
			// A preferred therapist can be off even when another therapist is rostered.
			if (!preferred || !(await serviceRostered(ctx, staff.filter(person => person._id !== preferred._id), args.date))) {
				return { error: NOT_SCHEDULED, alternatives: [] };
			}
		}
		return { error: SLOT_CONFLICT, alternatives: nearestTimes(slots, start) };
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
	const now = Date.now();
	await ctx.db.patch(args.sessionId, {
		bookingFlowAt: now,
		confirmedServiceContact: retainedServiceContact(session),
		pendingServiceQuote: {
			serviceSlug: service.slug, serviceName: service.name, durationMin: option.durationMin, ...(preferred ? { staffId: preferred._id } : {}),
			start, guestName, guestPhone, price: option.price,
			...(option.rangedPrice ? { rangedPrice: option.rangedPrice } : {}),
			...(rangeOffer ? { rangeOffer } : {}),
			currency: service.currency, createdAt: now,
			intakeRevision: intake.revision, ...(intakeProposalId ? { intakeProposalId } : {}), ...(Object.keys(answers).length ? { intakeAnswers: answers } : {})
		}
	});
	return {
		service: service.name, date: args.date, time: args.time, durationMin: option.durationMin,
		staff: preferred ? firstName(preferred.name) : 'any available therapist/staff',
		...(requestedName && !preferred ? { staffPreferenceIgnored: `No active ${requestedName} offers this service; any available staff member will be assigned.` } : {}),
		guestName, guestPhone, price: option.price, currency: service.currency,
		...(rangeOffer ? {
			pricingMode: 'range' as const,
			minimum: rangeOffer.minimum,
			maximum: rangeOffer.maximum,
			deposit: rangeOffer.deposit,
			dueNow: rangeOffer.dueNow,
			conditions: rangeOffer.conditions,
			cancellationPolicy: rangeOffer.cancellationPolicy,
			offerVersion: rangeOffer.version,
		} : {}),
		...(intakeProposalId ? { intakeProposalId } : {}),
		...(bookedQuestions.length ? { bookedQuestions } : {}),
		...(needsPrivateFollowUp ? { privateFollowUp: 'Arrange to provide the remaining details privately with the resort desk before the service.' } : {})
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

export const confirmChatServiceBooking = internalMutation({
	args: { durableTool: v.optional(durableToolValidator), sessionId: v.id('conversations'), deadlineAt: v.optional(v.number()), expectedProposal: v.optional(v.string()) },
	handler: async (ctx, args) => withDurableTool(ctx, args.sessionId, args.durableTool, async (event) => {
		const session = await sessionFor(ctx, args.sessionId);
		assertChatWriteAllowed(session, args.deadlineAt);
		const quote = session.pendingServiceQuote;
		assertSameProposal(quote, args.expectedProposal);
		if (!quote) refuse('refused', 'No prepared service booking. Call prepare_service_booking first.');
		const existing = quote.appointmentId ? await ctx.db.get(quote.appointmentId) : null;
		if (existing) {
			if (existing.status === 'cancelled') refuse('refused', 'That appointment has been cancelled. Prepare a new booking if the guest requests one.');
			return {
				appointmentId: existing._id, confirmationCode: existing.confirmationCode,
				accessToken: existing.accessToken,
				paymentRequired: Boolean(existing.rangeOffer),
				depositPaid: existing.amountPaid > 0,
				...(existing.rangeOffer ? {
					pricingMode: 'range' as const,
					minimum: existing.rangeOffer.minimum,
					maximum: existing.rangeOffer.maximum,
					deposit: existing.rangeOffer.deposit,
					dueNow: existing.rangeOffer.dueNow,
					conditions: existing.rangeOffer.conditions,
					cancellationPolicy: existing.rangeOffer.cancellationPolicy,
					offerVersion: existing.rangeOffer.version,
				} : {}),
				service: quote.serviceName, durationMin: quote.durationMin ?? (existing.end - existing.start) / MINUTE, price: existing.price, currency: existing.currency, ...resortLocalParts(existing.start),
				staff: firstName((await ctx.db.get(existing.staffId))?.name ?? 'Staff'), alreadyConfirmed: true
			};
		}
		if (Date.now() - quote.createdAt >= (await getEffectiveSettings(ctx)).bookingRules.chatQuoteValidityMinutes * 60_000) {
			refuse('refused', 'The prepared service booking expired. Call prepare_service_booking again.');
		}
		const service = await activeService(ctx, quote.serviceSlug);
		const stale = { error: 'The service details changed. Call prepare_service_booking again.', alternatives: [] };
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
		const date = resortLocalParts(quote.start).date;
		// Only the provider's verified sender number can establish a stay link.
		const verifiedPhone = session.channel === 'whatsapp' ? session.visitorPhone : undefined;
		const stays = verifiedPhone && verifiedPhone.trim() === quote.guestPhone ? await bookingsByPhone(ctx, verifiedPhone, 100) : [];
		// Link only a stay that covers the service date (arrival and departure days included).
		const stay = stays.filter((booking) => booking.status !== 'cancelled' && booking.checkIn <= date && booking.checkOut >= date)
			.sort((a, b) => a.checkIn.localeCompare(b.checkIn))[0];
		const attendee = args.expectedProposal && session.channel === 'web' && event?.channel === 'web'
			&& event.admittedAt !== undefined && quote.createdAt <= event.admittedAt
			? await confirmServiceAttendee(ctx, event.serviceAttendee)
			: null;
		let created: Awaited<ReturnType<typeof createAppointmentRecord>>;
		try {
			created = await createAppointmentRecord(ctx, {
				serviceId: service._id, durationMin: option.durationMin, expectedPrice: quote.price, expectedRange: quote.rangedPrice ?? null, start: quote.start, ...(quote.staffId ? { staffId: quote.staffId } : {}),
				guestName: quote.guestName, guestPhone: quote.guestPhone,
				...(quote.intakeRevision === undefined ? { contactOnlyChatQuote: true } : { intakeRevision: quote.intakeRevision, intakeAnswers: quote.intakeAnswers }),
				guestEmail: session.visitorEmail,
				attendeeId: attendee?.customerId,
				...(stay ? { bookingId: stay._id } : {}), chatSessionId: args.sessionId,
				source: session.channel === 'facebook' ? 'messenger' : session.channel === 'email' || session.channel === 'sms' ? 'admin' : session.channel
			});
		} catch (error) {
			if (!(error instanceof Error) || error.message !== SLOT_CONFLICT) throw error;
			const staff = await activeServiceStaff(ctx, service, quote.staffId);
			const slots = await openStarts(ctx, staff, date, (option.durationMin + service.bufferMin) * MINUTE);
			return { error: SLOT_CONFLICT, alternatives: nearestTimes(slots, quote.start) };
		}
		await spendServiceBookingBudget(ctx, quote.guestPhone);
		await ctx.db.patch(args.sessionId, {
			pendingServiceQuote: { ...quote, appointmentId: created.appointmentId },
			confirmedServiceContact: { guestName: quote.guestName, guestPhone: quote.guestPhone, createdAt: quote.createdAt },
		});
		return {
			appointmentId: created.appointmentId, confirmationCode: created.confirmationCode,
			accessToken: created.accessToken,
			paymentRequired: Boolean(created.rangeOffer),
			depositPaid: false,
			...(created.rangeOffer ? {
				pricingMode: 'range' as const,
				minimum: created.rangeOffer.minimum,
				maximum: created.rangeOffer.maximum,
				deposit: created.rangeOffer.deposit,
				dueNow: created.rangeOffer.dueNow,
				conditions: created.rangeOffer.conditions,
				cancellationPolicy: created.rangeOffer.cancellationPolicy,
				offerVersion: created.rangeOffer.version,
			} : {}),
			service: service.name, durationMin: option.durationMin, price: option.price, currency: service.currency, ...resortLocalParts(quote.start),
			staff: firstName((await ctx.db.get(created.staffId))?.name ?? 'Staff'), alreadyConfirmed: false
		};
	})
});

async function guestAppointments(ctx: ReadCtx, session: Doc<'conversations'>) {
	const fromChat = await ctx.db.query('appointments').withIndex('by_chatSession', (q) => q.eq('chatSessionId', session._id)).order('desc').take(20);
	const phone = session.channel === 'whatsapp' ? session.visitorPhone?.trim() : undefined;
	const byPhone = phone
		? await ctx.db.query('appointments').withIndex('by_guestPhone', (q) => q.eq('guestPhone', phone)).order('desc').take(20)
		: [];
	return [...new Map([...fromChat, ...byPhone].map((row) => [row._id, row])).values()];
}

export const listChatGuestServiceBookings = internalQuery({
	args: { sessionId: v.id('conversations') },
	handler: async (ctx, args) => {
		const appointments = (await guestAppointments(ctx, await sessionFor(ctx, args.sessionId)))
			.filter((row) => row.start > Date.now()).sort((a, b) => a.start - b.start).slice(0, 10);
		return await Promise.all(appointments.map(async (row) => {
			const payable = Boolean(
				row.rangeOffer && row.status === 'booked' && row.paymentStatus === 'unpaid' && !row.coverage
				&& ((row.amountPaid === 0 && !row.rangeFinal && Date.now() < appointmentHoldExpiresAt(row))
					|| (row.rangeFinal && row.price > row.amountPaid - row.amountRefunded))
			);
			return {
				appointmentId: row._id,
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
