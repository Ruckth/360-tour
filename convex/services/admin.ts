import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { editorSupplies, usedSupplies } from './private/serviceSupplies';
import { adminQuery } from '../auth/model';
import { appointmentAddOns } from './private/addOns';
import { appointmentAddOnsMinutes, notFreeForExtra } from '../shared/serviceAddOns';
import { appointmentHistoryPage } from './private/appointmentChanges';
import { appointmentFinancials } from './private/appointmentFinance';
import { findServiceOption } from './private/serviceCatalog';
import { APPOINTMENT_LOOKBACK, overlappingTimeOff, assertAppointmentStart, boundedIntegrityRows, historicalWarnings, activeServiceStaff, serviceDayAvailability, scheduleDays, staffBusyRanges, heldTime, firstStaffBlocker, openStarts, staffDayRail, pastShiftEnd, choosingFor, therapistFor, type SlotAsk } from './private/serviceSlots';
import { bedProblem, bedProblemFor, bedsFor, bedTimes } from './private/beds';
import { TURNAROUND_STEP_MIN, blockMinutes, canEditTurnaround, serviceMinutes, turnaroundMinutes, turnaroundProblem, wasUndone, withTurnaround } from '../shared/appointmentWindow';
import { bedSteps } from '../shared/beds';
import { blocksTime, localDateTimeUtc, localDayRange, planWorking } from '../shared/schedule';
import { serviceOptions } from '../shared/serviceOptions';
import { resortLocalParts, resortMidnight } from '../shared/time';
import { addDays } from '../shared/dates';
import { MAX_ACTIVE_CALENDAR_STAFF, MAX_ARCHIVED_CALENDAR_STAFF } from '../shared/calendarColors';
import { DAY, MINUTE, SELECTED_STAFF_READ_LIMIT, ScheduleBlock, adminStarts, assertPageSize, boundedStaff, countUpcoming, loadAppointment } from './private/administration';
import { inGroups } from '../lib/readBudget';
import { refuse } from '../shared/refuse';
import { assertValidIsoDate } from '../shared/validation';
import { reachesContact, reachReader, withoutErasing } from '../pos/model';
import { seenOnArg } from '../shared/customerToday';
import { isGuestContact, withoutGuestContact } from '../shared/customerPermissions';

export const serviceSupplies = adminQuery({
  args: { serviceId: v.id('services') },
  handler: (ctx, { serviceId }) => editorSupplies(ctx, serviceId),
});

export const appointmentSupplies = adminQuery({
  args: { appointmentId: v.id('appointments') },
  handler: (ctx, { appointmentId }) => usedSupplies(ctx, appointmentId),
});

export const listStaff = adminQuery({
	args: { includeArchived: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		const rows = args.includeArchived
			? await ctx.db.query('staff').take(201)
			: await ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active')).take(201);
		if (rows.length > 200) refuse('refused', 'Too many staff to show safely. Narrow the list or contact support.');
		return rows;
	}
});

/** Shown before archiving a staff member or service. */
export const countUpcomingAppointments = adminQuery({
	args: { staffId: v.optional(v.id('staff')), serviceId: v.optional(v.id('services')) },
	handler: async (ctx, args) => {
		if (args.staffId) return await countUpcoming(ctx, { staffId: args.staffId });
		if (args.serviceId) return await countUpcoming(ctx, { serviceId: args.serviceId });
		refuse('refused', 'Choose a staff member or service');
	}
});

/** The earliest appointment still blocking this person's time (the one that blocks archiving), or null. */
export const firstUpcomingAppointment = adminQuery({
	args: { staffId: v.id('staff') },
	handler: async (ctx, { staffId }) => {
		// eslint-disable-next-line convex-queries/no-clock -- decides whether this person can be archived: visits still to come
		const now = Date.now();
		const rows = ctx.db.query('appointments').withIndex('by_staff_start', (q) => q.eq('staffId', staffId).gte('start', now - APPOINTMENT_LOOKBACK));
		for await (const appointment of boundedIntegrityRows(rows)) {
			if (appointment.blockedUntil > now && blocksTime(appointment)) return { appointmentId: appointment._id, start: appointment.start };
		}
		return null;
	}
});

const SEARCH_RESULT_LIMIT = 20;
/** Name matches read before the date window is applied; reaching it is reported, never hidden. */
const SEARCH_CANDIDATE_LIMIT = 256;
const SEARCH_WINDOW_DAYS = 365;
const NEXT_WINDOW_DAYS = 30;

/**
 * Cross-date lookup for the calendar search: guest-name matches (word prefix) and an exact reference,
 * within a year either side of today, at most 20, upcoming nearest first and then the most recent past.
 * One taken back with Undo is found by its reference only.
 */
export const searchAppointments = adminQuery({
	args: { query: v.string(), cursor: v.optional(v.union(v.string(), v.null())) },
	handler: async (ctx, args) => {
		const text = args.query.trim();
		if (text.length < 2 || text.length > 100) return { results: [], windowDays: SEARCH_WINDOW_DAYS, sampled: false, continueCursor: null };
		// eslint-disable-next-line convex-queries/no-clock -- search around today, as of when it was typed
		const now = Date.now();
		const found = new Map<string, Doc<'appointments'>>();
		if (args.cursor == null) {
			const byCode = await ctx.db.query('appointments').withIndex('by_confirmationCode', (q) => q.eq('confirmationCode', text.toUpperCase())).take(5);
			for (const row of byCode) found.set(row._id, row);
		}
		const names = ctx.db.query('appointments').withSearchIndex('search_guestName', (q) => q.search('guestName', text));
		const page = args.cursor === undefined ? null : await names.paginate({
			cursor: args.cursor, numItems: SEARCH_RESULT_LIMIT - found.size,
		});
		const byName = page ? page.page : await names.take(SEARCH_CANDIDATE_LIMIT);
		for (const row of byName) if (!wasUndone(row)) found.set(row._id, row);
		const sampled = page ? !page.isDone : byName.length === SEARCH_CANDIDATE_LIMIT;
		const inWindow = (await withoutErasing(ctx, [...found.values()], row => row.attendeeId)).filter((row) => Math.abs(row.start - now) <= SEARCH_WINDOW_DAYS * DAY);
		const upcoming = inWindow.filter((row) => row.end >= now).sort((a, b) => a.start - b.start);
		const past = inWindow.filter((row) => row.end < now).sort((a, b) => b.start - a.start);
		const openable: Doc<'appointments'>[] = [];
		const staffExists = new Map<Id<'staff'>, boolean>();
		for (const row of [...upcoming, ...past]) {
			let exists = staffExists.get(row.staffId);
			if (exists === undefined) {
				exists = Boolean(await ctx.db.get(row.staffId));
				staffExists.set(row.staffId, exists);
			}
			// The calendar link resolver requires this staff record, including archived staff.
			if (exists) openable.push(row);
			if (openable.length === SEARCH_RESULT_LIMIT) break;
		}
		return {
			windowDays: SEARCH_WINDOW_DAYS,
			sampled,
			continueCursor: page && !page.isDone ? page.continueCursor : null,
			results: openable.map((row) => ({
				_id: row._id, start: row.start, end: row.end, staffId: row.staffId, serviceId: row.serviceId,
				guestName: row.guestName, confirmationCode: row.confirmationCode, status: row.status,
			})),
		};
	}
});

/**
 * The first appointment starting in [from, until) (30 days) that the calendar's current filters would show; null when none.
 * Cancelled ones count only when `includeCancelled`.
 */
export const nextAppointment = adminQuery({
	args: {
		from: v.number(),
		hiddenStaffIds: v.optional(v.array(v.id('staff'))),
		hiddenServiceIds: v.optional(v.array(v.id('services'))),
		hiddenStatuses: v.optional(v.array(v.string())),
		includeCancelled: v.optional(v.boolean()),
		// A fresh activation uses a distinct client query key.
		requestedAt: v.optional(v.number()),
		verify: v.optional(v.object({ appointmentId: v.id('appointments'), start: v.number() })),
	},
	handler: async (ctx, args) => {
		const { from } = args;
		if (!Number.isSafeInteger(from)) refuse('refused', 'Invalid start');
		if ((args.hiddenStaffIds?.length ?? 0) > 200 || (args.hiddenServiceIds?.length ?? 0) > 200 || (args.hiddenStatuses?.length ?? 0) > 20) refuse('refused', 'Too many filters');
		const until = from + NEXT_WINDOW_DAYS * DAY;
		const hiddenStaff = new Set<string>(args.hiddenStaffIds);
		const hiddenServices = new Set<string>(args.hiddenServiceIds);
		const hiddenStatuses = new Set(args.hiddenStatuses);
		const visible = (row: Doc<'appointments'>) =>
			(row.status !== 'cancelled' || args.includeCancelled && !wasUndone(row)) &&
			!hiddenStaff.has(row.staffId) && !hiddenServices.has(row.serviceId) && !hiddenStatuses.has(row.status);
		const result = (row: Doc<'appointments'>) => ({ appointment: { _id: row._id, start: row.start, staffId: row.staffId }, until });
		if (args.verify) {
			const row = await ctx.db.get(args.verify.appointmentId);
			if (row && row.start === args.verify.start && row.start >= from && row.start < until &&
				visible(row) && await ctx.db.get(row.staffId)) return result(row);
			return { appointment: null, until };
		}
		const rows = ctx.db.query('appointments').withIndex('by_start', (q) => q.gte('start', from).lt('start', until));
		const missingStaff = new Set<Id<'staff'>>();
		for await (const row of boundedIntegrityRows(rows)) {
			if (!visible(row) || missingStaff.has(row.staffId)) continue;
			if (await ctx.db.get(row.staffId)) return result(row);
			missingStaff.add(row.staffId);
		}
		return { appointment: null, until };
	}
});

export const upcomingOptionUsage = adminQuery({
	args: { serviceId: v.id('services') },
	returns: v.array(v.object({ durationMin: v.number(), count: v.number() })),
	handler: async (ctx, { serviceId }) => {
		// eslint-disable-next-line convex-queries/no-clock -- booked visits still to come, before an option is taken away
		const now = Date.now();
		const rows = ctx.db.query('appointments').withIndex('by_service_start', q => q.eq('serviceId', serviceId).gt('start', now));
		const counts = new Map<number, number>();
		for await (const appointment of boundedIntegrityRows(rows)) {
			if (appointment.status !== 'booked' && appointment.status !== 'arrived') continue;
			const durationMin = serviceMinutes(appointment);
			counts.set(durationMin, (counts.get(durationMin) ?? 0) + 1);
		}
		return [...counts].sort(([a], [b]) => a - b).map(([durationMin, count]) => ({ durationMin, count }));
	}
});

export const listServices = adminQuery({
	args: { includeArchived: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		const rows = args.includeArchived
			? await ctx.db.query('services').take(201)
			: await ctx.db.query('services').withIndex('by_status', q => q.eq('status', 'active')).take(201);
		if (rows.length > 200) refuse('refused', 'Too many services to show safely. Narrow the list or contact support.');
		return rows.map(service => ({ ...service, options: serviceOptions(service) }));
	}
});

/** People whose working time and time off are read side by side. */
const STAFF_AT_ONCE = 20;

/**
 * The Spa calendar's days: appointments, working time and blocks. They change with every booking, the team and the
 * services hardly ever, so with `lists: false` the page asks those on their own (listStaff, listServices) and `staff` holds only
 * the archived people with appointments here. A tab opened before that doesn't send it and still gets both lists.
 * `appointmentsOnly`: Today's summary needs the same appointments without the roster.
 */
export const listSchedule = adminQuery({
	args: {
		from: v.number(), to: v.number(), staffIds: v.optional(v.array(v.id('staff'))),
		appointmentsOnly: v.optional(v.boolean()), lists: v.optional(v.boolean()), ...seenOnArg
	},
	handler: async (ctx, args) => {
		if (!Number.isSafeInteger(args.from) || !Number.isSafeInteger(args.to) || args.to <= args.from || args.to - args.from > 14 * DAY) refuse('refused', 'Schedule range must be at most 14 days');
		const selected = args.staffIds ? new Set(args.staffIds) : undefined;
		const inRange: Doc<'appointments'>[] = [];
		// A few selected people: read only their appointments. Otherwise one scan of the range.
		const ranges = selected && selected.size <= SELECTED_STAFF_READ_LIMIT
			? [...selected].map((staffId) => ctx.db.query('appointments').withIndex('by_staff_start', (q) =>
				q.eq('staffId', staffId).gte('start', args.from - APPOINTMENT_LOOKBACK).lt('start', args.to)
			))
			: [ctx.db.query('appointments').withIndex('by_start', (q) =>
				q.gte('start', args.from - APPOINTMENT_LOOKBACK).lt('start', args.to)
			)];
		const readAppointments = async () => {
			for (const range of ranges) {
				for await (const appointment of boundedIntegrityRows(range)) {
					const occupiedUntil = blocksTime(appointment) ? appointment.blockedUntil : appointment.end;
					if (occupiedUntil > args.from && (!selected || selected.has(appointment.staffId))) inRange.push(appointment);
					if (inRange.length > 2000) refuse('refused', 'Too many appointments to show safely. Narrow the calendar range.');
				}
			}
			inRange.sort((a, b) => a.start - b.start);
		};
		const [activeRows, services, bedRule] = await Promise.all([
			ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active')).take(MAX_ACTIVE_CALENDAR_STAFF + 1),
			args.appointmentsOnly || args.lists === false ? [] : ctx.db.query('services').take(201),
			// Beds are everybody's: a part of the staff would give a wrong number.
			args.appointmentsOnly || selected ? null : bedsFor(ctx, {}),
			readAppointments(),
		]);
		if (activeRows.length > MAX_ACTIVE_CALENDAR_STAFF) refuse('refused', 'Too many staff to show safely. Contact support.');
		const active = activeRows.filter(person => !selected || selected.has(person._id));
		// Archived staff appear only when they have appointments in range, so their history stays visible.
		const activeIds = new Set(active.map((person) => person._id));
		const archivedIds = [...new Set(inRange.map((appointment) => appointment.staffId))].filter((id) => !activeIds.has(id));
		// Bounded so every column the calendar shows fits a saved column order (shared/calendarColors).
		if (archivedIds.length > MAX_ARCHIVED_CALENDAR_STAFF) refuse('refused', 'Too many archived staff with appointments in this range. Narrow the calendar range.');
		const archived = (await Promise.all(archivedIds.map((id) => ctx.db.get(id)))).filter((person): person is Doc<'staff'> => !!person);
		const staff = [...active, ...archived];
		const staffSet = new Set(staff.map((person) => person._id));
		// Someone with their own list sees who comes when; how to reach them and their notes by the contact rule.
		const reach = reachReader(ctx, ctx.operationsAccess);
		const appointments: Array<Doc<'appointments'> & { contactHidden?: true }> = await Promise.all(inRange.filter((appointment) => staffSet.has(appointment.staffId))
			.map(async appointment => await reach.guestContact(appointment) ? appointment : withoutGuestContact(appointment)));
		if (args.appointmentsOnly) {
			return { staff: [], services: [], appointments, blocks: [] as ScheduleBlock[], shifts: [], beds: undefined };
		}
		if (services.length > 200) refuse('refused', 'Too many services to show safely. Contact support.');
		const blocks: ScheduleBlock[] = [];
		// Working time from the roster (override or weekly pattern), so calendars can shade off-hours.
		const shifts: Array<{ staffId: Id<'staff'>; start: number; end: number }> = [];
		const clip = (start: number, end: number) => (start < args.to && end > args.from ? { start: Math.max(start, args.from), end: Math.min(end, args.to) } : null);
		const timeOffOf = async (staffId: Id<'staff'>) => {
			const rows: Doc<'staffTimeOff'>[] = [];
			for await (const row of overlappingTimeOff(ctx, staffId, args.from, args.to)) rows.push(row);
			return rows;
		};
		const [plans, bedRanges] = await Promise.all([inGroups(staff.map(person => async () => {
			const [days, timeOff] = await Promise.all([scheduleDays(ctx, person, args.from, args.to), timeOffOf(person._id)]);
			return { staffId: person._id, days, timeOff };
		}), STAFF_AT_ONCE), bedRule ? bedTimes(ctx, inRange, args.to) : []]);
		for (const { staffId, days, timeOff } of plans) {
			for (const { date, plan, override } of days) {
				for (const [start, end] of planWorking(date, plan)) {
					const range = clip(start, end);
					if (range) shifts.push({ staffId, ...range });
				}
				for (const block of plan.breaks) {
					const range = clip(localDateTimeUtc(date, block.start), localDateTimeUtc(date, block.end));
					// The date, the break as stored and the whole day's plan, so an edit can be checked against what was shown.
					if (range) blocks.push({ staffId, ...range, label: block.label, kind: 'break', date, original: block, plan, override });
				}
			}
			for (const row of timeOff) {
				blocks.push({ staffId, start: Math.max(row.start, args.from), end: Math.min(row.end, args.to), label: row.label, kind: 'time_off', timeOff: row });
			}
		}
		return { staff: args.lists === false ? archived : staff, services, appointments, blocks, shifts, beds: bedRule ? { have: bedRule.have, inUse: bedSteps(bedRanges) } : undefined };
	}
});

/** How far back Today looks for visits nobody closed, and the most it lists. */
export const UNCLOSED_DAYS = 60;
export const UNCLOSED_LIMIT = 100;
const STILL_OPEN = ['booked', 'arrived', 'in_service'] as const;

/**
 * Visits nobody marked done or no-show, oldest first: every one that ended before the resort's `today`, up to
 * UNCLOSED_DAYS back, and today's ended ones on a stay already checked out (the desk left those for the spa).
 * `list`: the rows, to close them. Nothing is changed by itself.
 */
export const unclosedVisits = adminQuery({
	args: { today: v.string(), list: v.optional(v.boolean()) },
	handler: async (ctx, { today, list }) => {
		assertValidIsoDate(today, 'Day');
		const start = resortMidnight(today), from = start - UNCLOSED_DAYS * DAY;
		// eslint-disable-next-line convex-queries/no-clock -- only for today's visits of a stay that has left; the day comes from the page, and tomorrow they are all in the list
		const now = Date.now();
		const read = (status: (typeof STILL_OPEN)[number], after: number, before: number) => ctx.db.query('appointments')
			.withIndex('by_status_and_end', q => q.eq('status', status).gte('end', after).lt('end', before)).take(UNCLOSED_LIMIT + 1);
		const [earlier, todays] = await Promise.all([
			Promise.all(STILL_OPEN.map(status => read(status, from, start))),
			Promise.all(STILL_OPEN.map(status => read(status, start, start + 2 * DAY))),
		]);
		const over = todays.flat().filter(visit => visit.bookingId && visit.end <= now);
		const stayIds = [...new Set(over.map(visit => visit.bookingId!))];
		const stays = await inGroups(stayIds.map(id => () => ctx.db.get(id)), 20);
		const left = new Set(stays.flatMap(stay => stay?.stayStatus === 'checked_out' ? [stay._id] : []));
		// Somebody being erased is in no list.
		const open = (await withoutErasing(ctx, [...earlier.flat(), ...over.filter(visit => left.has(visit.bookingId!))], visit => visit.attendeeId))
			.sort((a, b) => a.start - b.start);
		const shown = open.slice(0, UNCLOSED_LIMIT);
		return {
			count: shown.length, more: open.length > shown.length || earlier.some(rows => rows.length > UNCLOSED_LIMIT),
			since: shown[0]?.start ?? null, days: UNCLOSED_DAYS,
			...(list ? { rows: shown.map(({ _id, start, guestName, confirmationCode, serviceNameSnapshot, status, paymentStatus, coverage, revision }) => ({
				_id, start, guestName, confirmationCode, service: serviceNameSnapshot, status, revision: revision ?? 0,
				paid: paymentStatus === 'paid' || Boolean(coverage),
			})) } : {}),
		};
	}
});

/** A stay with more visits than this says there are more. */
const STAY_VISITS = 40;

/** The massages booked on one stay, soonest first, for the stay's own page. Cancelled and undone ones are left out. */
export const stayVisits = adminQuery({
	args: { bookingId: v.id('bookings') },
	handler: async (ctx, { bookingId }) => {
		const rows = await ctx.db.query('appointments').withIndex('by_booking', q => q.eq('bookingId', bookingId)).take(STAY_VISITS + 1);
		const shown = await withoutErasing(ctx, rows.slice(0, STAY_VISITS).filter(row => row.status !== 'cancelled' && !wasUndone(row)), row => row.attendeeId);
		return {
			more: rows.length > STAY_VISITS,
			visits: shown.sort((a, b) => a.start - b.start).map(({ _id, start, guestName, serviceNameSnapshot, status }) => ({ _id, start, guestName, service: serviceNameSnapshot, status })),
		};
	}
});

/** Minutes the chosen add-ons add to this service, or null when they can't go with it (then no time is open). */
async function addOnsMinutesFor(ctx: QueryCtx, service: Doc<'services'>, addOnIds: Id<'serviceAddOns'>[] | undefined, serviceMin: number) {
	if (!addOnIds?.length) return 0;
	const { addOns, problem } = await appointmentAddOns(ctx, service, addOnIds, { serviceMin, turnaroundMin: service.bufferMin });
	return problem ? null : appointmentAddOnsMinutes({ addOns });
}

const addOnIdsArg = v.optional(v.array(v.id('serviceAddOns')));

/** New bookings start on the quarter hour, as findOpenSlots offers them. */
const SLOT_STEP = 15 * MINUTE;

/**
 * Open times, each with `autoStaffId`: who `createAppointment` picks when no staff is given
 * (Settings › Booking rules, "First place offered"), so the dialog can preview the assignment.
 */
export const findOpenSlots = adminQuery({
	args: { serviceId: v.id('services'), durationMin: v.optional(v.number()), addOnIds: addOnIdsArg, date: v.string(), staffId: v.optional(v.id('staff')) },
	handler: async (ctx, args) => {
		const service = await ctx.db.get(args.serviceId);
		if (!service) return [];
		const option = findServiceOption(service, args.durationMin);
		if (!option) return [];
		const addOnsMin = await addOnsMinutesFor(ctx, service, args.addOnIds, option.durationMin);
		if (addOnsMin === null) return [];
		const day = localDayRange(args.date);
		const occupyMs = blockMinutes(option.durationMin + addOnsMin, service.bufferMin) * MINUTE;
		const beds = await bedsFor(ctx, service);
		const staffId = args.staffId;
		// eslint-disable-next-line convex-queries/no-clock -- availability: past times follow other rules than future ones
		if (staffId && args.date <= resortLocalParts(Date.now()).date) {
			const person = await ctx.db.get(staffId);
			if (!person) return [];
			const canBookFuture = person.status === 'active' && service.status === 'active' && service.staffIds.includes(staffId);
			const slots = await adminStarts(ctx, [person], args.date, { occupyMs, beds });
			return slots
				// eslint-disable-next-line convex-queries/no-clock -- availability: only a time that is already over may go to someone who can't be booked any more
				.filter(slot => canBookFuture || slot.start + occupyMs <= Date.now())
				.map(slot => ({ ...slot, autoStaffId: staffId }));
		}
		if (service.status !== 'active') return [];
		const staff = await activeServiceStaff(ctx, service, staffId);
		const choosing = staff.length > 1 ? await choosingFor(ctx) : undefined;
		const { slots, therapists } = await serviceDayAvailability(ctx, staff, day, { occupyMs, beds, choosing });
		return slots.map((slot) => ({ ...slot, autoStaffId: choosing ? therapistFor(slot, therapists, occupyMs, choosing)! : slot.staffIds[0] }));
	}
});

const NEXT_SLOT_DAYS = 14;

/**
 * The first future open start after `afterDate` for the same service, length and (optional) staff choice
 * as findOpenSlots, searching at most 14 days; `through` names the last date searched. With `appointmentId`,
 * the appointment being moved keeps its own length, blocks nothing and keeps its therapist as a choice.
 */
export const findNextOpenSlot = adminQuery({
	args: { serviceId: v.id('services'), durationMin: v.optional(v.number()), addOnIds: addOnIdsArg, afterDate: v.string(), staffId: v.optional(v.id('staff')), appointmentId: v.optional(v.id('appointments')) },
	handler: async (ctx, args) => {
		// eslint-disable-next-line convex-queries/no-clock -- availability: never offers a day that is over
		const today = resortLocalParts(Date.now()).date;
		const first = addDays(args.afterDate < today ? today : args.afterDate, args.afterDate < today ? 0 : 1);
		const through = addDays(first, NEXT_SLOT_DAYS - 1);
		const search = async (staff: Doc<'staff'>[], ask: SlotAsk) => {
			for (let date = first; date <= through && staff.length; date = addDays(date, 1)) {
				const { slots } = await serviceDayAvailability(ctx, staff, localDayRange(date), ask);
				if (slots.length) return { slot: { date, start: slots[0].start }, from: first, through };
			}
			return { slot: null, from: first, through };
		};
		if (args.appointmentId) {
			const moved = await loadAppointment(ctx, args.appointmentId);
			const person = args.staffId ? await ctx.db.get(args.staffId) : null;
			const movedService = await ctx.db.get(moved.serviceId);
			const performs = person && (person._id === moved.staffId || movedService?.staffIds.includes(person._id));
			return await search(performs && person.status === 'active' ? [person] : [], { occupyMs: moved.blockedUntil - moved.start, beds: await bedsFor(ctx, movedService ?? {}), moving: [moved] });
		}
		const service = await ctx.db.get(args.serviceId);
		const option = service ? findServiceOption(service, args.durationMin) : null;
		if (!service || !option || service.status !== 'active') return { slot: null, from: first, through };
		const staff = await activeServiceStaff(ctx, service, args.staffId);
		if (!staff.length) return { slot: null, from: first, through };
		const addOnsMin = await addOnsMinutesFor(ctx, service, args.addOnIds, option.durationMin);
		if (addOnsMin === null) return { slot: null, from: first, through };
		return await search(staff, { occupyMs: blockMinutes(option.durationMin + addOnsMin, service.bufferMin) * MINUTE, beds: await bedsFor(ctx, service) });
	}
});

/** Resolve a calendar link using the same operations access as the schedule. */
export const resolveCalendarAppointment = adminQuery({
	args: { appointmentId: v.string() },
	handler: async (ctx, { appointmentId }) => {
		const id = ctx.db.normalizeId('appointments', appointmentId);
		const appointment = id ? await ctx.db.get(id) : null;
		if (!appointment || !await ctx.db.get(appointment.staffId)) return null;
		return { id: appointment._id, staffId: appointment.staffId, start: appointment.start };
	}
});

/** The original booking reference for rebooked appointments, including ones outside the visible calendar dates. */
export const getAppointmentReference = adminQuery({
	args: { appointmentId: v.id('appointments') },
	handler: async (ctx, args) => {
		return (await ctx.db.get(args.appointmentId))?.confirmationCode ?? null;
	}
});

type StartFix = { extraMin: number | null; nearestStart: number | null; otherStaff: { _id: Id<'staff'>; name: string } | null };

/**
 * Why `person` (who performs the service) can't take a new booking at the future `start`, and the ways out:
 * the nearest start that fits them, another free person who performs it at the same time (the one
 * createAppointment picks), and, when only the add-on minutes don't fit, `extraMin`,
 * so staff can drop the add-ons and keep the time. Only a 15-minute start can be booked, so only one gets
 * the same-time ways out.
 */
async function startClash(ctx: QueryCtx, service: Doc<'services'>, person: Doc<'staff'>, start: number, occupied: number, baseOccupied: number): Promise<{ problem: string | null; fix: StartFix }> {
	const date = resortLocalParts(start).date;
	const aligned = start % SLOT_STEP === 0;
	const beds = await bedsFor(ctx, service);
	const extraMin = aligned && occupied > baseOccupied && !(await staffBusyRanges(ctx, person, start, start + baseOccupied)).length
		&& !await bedProblem(ctx, { beds, wanted: [[start, start + baseOccupied]] })
		? (occupied - baseOccupied) / MINUTE : null;
	let nearestStart: number | null = null;
	for (const slot of await openStarts(ctx, [person], date, { occupyMs: occupied, beds })) {
		if (nearestStart === null || Math.abs(slot.start - start) < Math.abs(nearestStart - start)) nearestStart = slot.start;
	}
	let otherStaff: StartFix['otherStaff'] = null;
	const others = aligned ? (await activeServiceStaff(ctx, service)).filter(other => other._id !== person._id) : [];
	if (others.length) {
		const choosing = await choosingFor(ctx);
		const { slots, therapists } = await serviceDayAvailability(ctx, others, localDayRange(date), { occupyMs: occupied, beds, choosing });
		const slot = slots.find(slot => slot.start === start);
		const chosen = slot && therapistFor(slot, therapists, occupied, choosing);
		const best = others.find(other => other._id === chosen);
		if (best) otherStaff = { _id: best._id, name: best.name };
	}
	return { problem: extraMin ? `${notFreeForExtra(person.name, extraMin)}.` : null, fix: { extraMin, nearestStart, otherStaff } };
}

export const previewAppointmentTime = adminQuery({
	args: { serviceId: v.id('services'), durationMin: v.optional(v.number()), addOnIds: addOnIdsArg, staffId: v.id('staff'), start: v.number(), appointmentId: v.optional(v.id('appointments')) },
	handler: async (ctx, args) => {
		const refused = (problem: string) => ({ warnings: [], needsReason: false, problem });
		try { assertAppointmentStart(args.start, { kind: 'admin_historical' }); }
		catch (error) { return refused(error instanceof Error ? error.message : 'Choose a valid service time'); }
		const service = await ctx.db.get(args.serviceId);
		const person = await ctx.db.get(args.staffId);
		if (!service || !person) refuse('not_found', 'Staff or service not found');
		const appointment = args.appointmentId ? await loadAppointment(ctx, args.appointmentId) : null;
		let occupied;
		// What the service alone would hold, so a clash caused only by add-on minutes can say so.
		let baseOccupied;
		if (appointment?.serviceId === args.serviceId && args.durationMin === undefined) {
			occupied = baseOccupied = appointment.blockedUntil - appointment.start;
		} else {
			const option = findServiceOption(service, args.durationMin);
			if (!option) return refused('This duration is no longer offered. Choose another length.');
			const addOns = await appointmentAddOns(ctx, service, args.addOnIds ?? [], { serviceMin: option.durationMin, turnaroundMin: service.bufferMin });
			if (addOns.problem) return refused(addOns.problem);
			occupied = blockMinutes(option.durationMin + appointmentAddOnsMinutes(addOns), service.bufferMin) * MINUTE;
			baseOccupied = blockMinutes(option.durationMin, service.bufferMin) * MINUTE;
		}
		// eslint-disable-next-line convex-queries/no-clock -- availability: a time that is over follows other rules than one still to come
		const now = Date.now();
		if (args.start + occupied > now) {
			let problem: string | null = null;
			let fix: StartFix | null = null;
			let shiftDay: string | undefined;
			const stays = args.start === appointment?.start && args.staffId === appointment.staffId;
			if ((!appointment || args.staffId !== appointment.staffId) && (service.status !== 'active' || !service.staffIds.includes(args.staffId))) problem = 'Choose an active service and a currently assigned staff member for current or future work.';
			if ((!appointment || blocksTime(appointment)) && (person.status !== 'active' || (await staffBusyRanges(ctx, person, args.start, args.start + occupied, appointment?._id, stays && appointment ? heldTime(appointment) : undefined)).length)) {
				// An archived service or a staff member who no longer performs it says so first.
				const unassigned = problem !== null;
				problem ??= 'The staff member is not available for the full service and turnaround. Choose another time or correct the conflicting schedule first.';
				// Ways out only for a new booking someone can take: never for an archived service or staff
				// member, nor a time that has already started.
				const bookable = person.status === 'active' && service.status === 'active' && service.staffIds.includes(person._id);
				if (!appointment && bookable && args.start >= now) {
					const clash = await startClash(ctx, service, person, args.start, occupied, baseOccupied);
					problem = clash.problem ?? problem;
					fix = clash.fix;
				}
				// A shift that ends is named, with its day, unless dropping the add-on minutes would fit.
				const past = unassigned || person.status !== 'active' || fix?.extraMin ? null
					: await pastShiftEnd(ctx, person, args.start, args.start + occupied - service.bufferMin * MINUTE, args.start + occupied);
				if (past) ({ problem, shiftDay } = past);
			}
			if (!problem && (!appointment || blocksTime(appointment))) {
				problem = await bedProblem(ctx, { beds: await bedsFor(ctx, service), wanted: [[args.start, args.start + occupied]], moving: appointment ? [appointment] : [] });
				if (problem && !appointment && args.start >= now) ({ fix } = await startClash(ctx, service, person, args.start, occupied, baseOccupied));
			}
			// `fix` only when a new booking's therapist isn't free: the ways out the dialog offers.
			return { warnings: [], needsReason: false, problem, ...(fix ? { fix } : {}), ...(shiftDay ? { shiftDay } : {}) };
		}
		return { ...await historicalWarnings(ctx, person, service, args.start, args.start + occupied, appointment?._id), problem: null };
	}
});

/**
 * The Day rail for one therapist on one date (New appointment): their working hours, what already fills
 * them, and each future 15-minute start in those hours where the service and its turnaround fit, `available`
 * when its add-on minutes fit too (the same rule as findOpenSlots). `working: false` when they don't work
 * that date, nothing fits, or the choice can't be booked; the dialog then shows plain open times.
 */
export const openTimesRail = adminQuery({
	args: { serviceId: v.id('services'), durationMin: v.optional(v.number()), addOnIds: addOnIdsArg, date: v.string(), staffId: v.id('staff') },
	handler: async (ctx, args) => {
		const none = { working: false as const };
		const service = await ctx.db.get(args.serviceId);
		const person = await ctx.db.get(args.staffId);
		const option = service ? findServiceOption(service, args.durationMin) : null;
		if (!service || !person || !option) return none;
		if (person.status !== 'active' || service.status !== 'active' || !service.staffIds.includes(person._id)) return none;
		const addOnsMin = await addOnsMinutesFor(ctx, service, args.addOnIds, option.durationMin);
		if (addOnsMin === null) return none;
		const rail = await staffDayRail(ctx, person, args.date);
		if (!rail) return none;
		const [dayStart] = localDayRange(args.date);
		const minutes = (at: number) => Math.round((at - dayStart) / MINUTE);
		const beds = await bedsFor(ctx, service);
		const starts = async (serviceMin: number) => new Set((await openStarts(ctx, [person], args.date, { occupyMs: blockMinutes(serviceMin, service.bufferMin) * MINUTE, beds })).map(slot => slot.start));
		const open = await starts(option.durationMin + addOnsMin);
		// Only starts the service itself fits: the struck ones are those the add-on minutes push into the next booking.
		const serviceFits = addOnsMin ? await starts(option.durationMin) : open;
		const startTimes: Array<{ startMin: number; available: boolean }> = [];
		for (let start = dayStart + Math.ceil((rail.workStart - dayStart) / SLOT_STEP) * SLOT_STEP; start < rail.workEnd; start += SLOT_STEP) {
			if (serviceFits.has(start)) startTimes.push({ startMin: minutes(start), available: open.has(start) });
		}
		// Nothing left today (a day off, a full day, or one already over): the dialog shows its "No open times".
		if (!startTimes.length) return none;
		return {
			working: true as const,
			workStartMin: minutes(rail.workStart),
			workEndMin: minutes(rail.workEnd),
			busyBlocks: rail.blocks.map(block => ({ startMin: minutes(block.start), endMin: minutes(block.end), label: block.label })),
			startTimes,
			serviceDurationMin: option.durationMin,
			addOnsDurationMin: addOnsMin,
			turnaroundMin: service.bufferMin,
		};
	}
});

/**
 * Read-only preview of updateAppointmentTurnaround: the same checks, plus the first blocker inside the added
 * interval and the longest turnaround that still fits. The mutation re-checks at write time.
 */
export const previewAppointmentTurnaround = adminQuery({
	args: { appointmentId: v.id('appointments'), turnaroundMin: v.number() },
	handler: async (ctx, args) => {
		const appointment = await loadAppointment(ctx, args.appointmentId);
		const none = { blocker: null, maxMin: null };
		if (!canEditTurnaround(appointment)) return { ...none, problem: 'Turnaround can only change while the appointment is booked, arrived or in service' };
		// The 24-hour check covers the whole start–end span on purpose (later including add-on minutes); don't switch it to serviceMinutes.
		const problem = turnaroundProblem(args.turnaroundMin, (appointment.end - appointment.start) / MINUTE);
		if (problem) return { ...none, problem };
		const window = withTurnaround(appointment, args.turnaroundMin);
		if (window.blockedUntil <= appointment.blockedUntil) return { ...none, problem: null };
		const staff = await ctx.db.get(appointment.staffId);
		if (!staff) return { ...none, problem: 'Staff member not found' };
		const blocker = await firstStaffBlocker(ctx, staff, appointment.blockedUntil, window.blockedUntil, appointment._id);
		if (!blocker) return { ...none, problem: await bedProblemFor(ctx, appointment, window) };
		const extraMin = Math.floor((blocker.start - appointment.blockedUntil) / MINUTE / TURNAROUND_STEP_MIN) * TURNAROUND_STEP_MIN;
		return { problem: null, blocker, maxMin: turnaroundMinutes(appointment) + extraMin };
	}
});

export const listAppointmentHistoryPage = adminQuery({
	args: { appointmentId: v.id('appointments'), paginationOpts: paginationOptsValidator, ...seenOnArg },
	handler: async (ctx, args) => {
		assertPageSize(args.paginationOpts.numItems);
		const page = await appointmentHistoryPage(ctx, args.appointmentId, args.paginationOpts);
		if (await reachesContact(ctx, ctx.operationsAccess, 'appointments', args.appointmentId)) return page;
		return { ...page, page: page.page.map(row => ({ ...row, changes: row.changes.filter(change => !isGuestContact(change.field)) })) };
	}
});

/** start-based range, [from,to); past/all include ended records. Consumers must follow the cursor. */
export const listTimeOffPage = adminQuery({
	args: { staffId: v.id('staff'), range: v.union(v.literal('upcoming'), v.literal('past'), v.literal('all')), from: v.optional(v.number()), to: v.optional(v.number()), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		assertPageSize(args.paginationOpts.numItems);
		if ((args.from !== undefined && !Number.isSafeInteger(args.from)) || (args.to !== undefined && !Number.isSafeInteger(args.to)) || (args.from !== undefined && args.to !== undefined && args.to <= args.from)) refuse('refused', 'Invalid time-off range');
		const result = await ctx.db.query('staffTimeOff').withIndex('by_staff_start', q => {
			const staff = q.eq('staffId', args.staffId);
			return args.from !== undefined ? (args.to !== undefined ? staff.gte('start', args.from).lt('start', args.to) : staff.gte('start', args.from)) : args.to !== undefined ? staff.lt('start', args.to) : staff;
		}).order('desc').paginate(args.paginationOpts);
		// eslint-disable-next-line convex-queries/no-clock -- past or coming time off, as of when the list was opened
		const now = Date.now();
		return { ...result, page: result.page.filter(row => args.range === 'all' || (args.range === 'past' ? row.end <= now : row.end > now)) };
	}
});

/** A therapist's day for an appointment that is moved: their hours and what else is in them, in minutes from midnight. Null when they don't work that date. */
export const dayForMove = adminQuery({
	args: { appointmentId: v.id('appointments'), staffId: v.id('staff'), date: v.string() },
	handler: async (ctx, { appointmentId, staffId, date }) => {
		const { _id } = await loadAppointment(ctx, appointmentId), person = await ctx.db.get(staffId);
		const rail = person && await staffDayRail(ctx, person, date, _id);
		if (!rail) return null;
		const [dayStart] = localDayRange(date), minutes = (at: number) => Math.round((at - dayStart) / MINUTE);
		return { workStartMin: minutes(rail.workStart), workEndMin: minutes(rail.workEnd), busyBlocks: rail.blocks.map(block => ({ startMin: minutes(block.start), endMin: minutes(block.end), label: block.label })) };
	}
});

/**
 * Open start times for moving this appointment, keeping its length and turnaround; it doesn't block itself.
 * Today and later offer only times from now, with the people who do the service (and whoever holds it).
 * `past` (Record past work) adds today's passed times and everyone; a day gone by is always past work.
 * While it is under way, the appointment's own start is a choice too, whatever minute it is, so another person can be put on it.
 */
export const rescheduleOptions = adminQuery({
	args: { appointmentId: v.id('appointments'), date: v.string(), past: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		const appointment = await loadAppointment(ctx, args.appointmentId);
		const service = await ctx.db.get(appointment.serviceId);
		// eslint-disable-next-line convex-queries/no-clock -- availability: a time that is over follows other rules than one still to come
		const now = Date.now();
		const today = resortLocalParts(now).date;
		const past = args.date < today || (args.date === today && args.past === true);
		const staff = past ? await boundedStaff(ctx) : service
			? (await Promise.all([...new Set([...service.staffIds, appointment.staffId])].map(id => ctx.db.get(id)))).filter((person): person is Doc<'staff'> => !!person && (person.status === 'active' || person._id === appointment.staffId)) : [];
		const length = appointment.blockedUntil - appointment.start;
		const underWay = appointment.start < now && now < appointment.blockedUntil;
		// Past work also covers a time that has started and isn't over yet.
		const since = past ? now - length + 1 : underWay ? appointment.start : now;
		const starts = await adminStarts(ctx, staff, args.date, { occupyMs: length, beds: await bedsFor(ctx, service ?? {}), moving: [appointment], nonBlocking: !blocksTime(appointment), since });
		// The grid has quarter hours only; one that began at 10:05 is looked up by itself.
		if (underWay && resortLocalParts(appointment.start).date === args.date && !starts.some(slot => slot.start === appointment.start)) {
			const free = await Promise.all(staff.map(async person => !blocksTime(appointment)
				|| (person.status === 'active' && !(await staffBusyRanges(ctx, person, appointment.start, appointment.blockedUntil, appointment._id)).length)));
			starts.push({ start: appointment.start, staffIds: staff.filter((_, i) => free[i]).map(person => person._id) });
			starts.sort((a, b) => a.start - b.start);
		}
		const slots = starts.filter(slot => past || slot.start >= now || (underWay && slot.start === appointment.start))
			.map(slot => slot.start + length <= now ? slot : { ...slot, staffIds: slot.staffIds.filter(id => id === appointment.staffId || service?.staffIds.includes(id)) }).filter(slot => slot.staffIds.length);
		return { staff: staff.map(({ _id, name }) => ({ _id, name })), slots };
	}
});

export const getAppointmentFinancials = adminQuery({
 args: { appointmentId: v.id('appointments') },
 handler: async (ctx, args) => {
  return await appointmentFinancials(ctx, await loadAppointment(ctx, args.appointmentId));
 }
});
