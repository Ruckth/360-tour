import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { adminQuery } from '../auth/model';
import { appointmentHistoryPage } from './private/appointmentChanges';
import { appointmentFinancials } from './private/appointmentFinance';
import { findServiceOption } from './private/serviceCatalog';
import { APPOINTMENT_LOOKBACK, overlappingTimeOff, assertAppointmentStart, boundedIntegrityRows, historicalWarnings, activeServiceStaff, serviceDayAvailability, scheduleDays, staffBusyRanges, firstStaffBlocker } from './private/serviceSlots';
import { TURNAROUND_STEP_MIN, blockMinutes, canEditTurnaround, serviceMinutes, turnaroundMinutes, turnaroundProblem, withTurnaround } from '../shared/appointmentWindow';
import { blocksTime, localDateTimeUtc, localDayRange, planWorking } from '../shared/schedule';
import { serviceOptions } from '../shared/serviceOptions';
import { resortLocalParts } from '../shared/time';
import { addDays } from '../shared/dates';
import { MAX_ACTIVE_CALENDAR_STAFF, MAX_ARCHIVED_CALENDAR_STAFF } from '../shared/calendarColors';
import { DAY, MINUTE, SELECTED_STAFF_READ_LIMIT, ScheduleBlock, adminStarts, assertPageSize, boundedStaff, countUpcoming, loadAppointment } from './private/administration';
import { refuse } from '../shared/refuse';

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
 */
export const searchAppointments = adminQuery({
	args: { query: v.string(), cursor: v.optional(v.union(v.string(), v.null())) },
	handler: async (ctx, args) => {
		const text = args.query.trim();
		if (text.length < 2 || text.length > 100) return { results: [], windowDays: SEARCH_WINDOW_DAYS, sampled: false, continueCursor: null };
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
		for (const row of byName) found.set(row._id, row);
		const sampled = page ? !page.isDone : byName.length === SEARCH_CANDIDATE_LIMIT;
		const inWindow = [...found.values()].filter((row) => Math.abs(row.start - now) <= SEARCH_WINDOW_DAYS * DAY);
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
			(row.status !== 'cancelled' || args.includeCancelled) &&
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

/** The Today summary needs the calendar's appointment selection without its roster metadata. */
export const listSchedule = adminQuery({
	args: {
		from: v.number(), to: v.number(), staffIds: v.optional(v.array(v.id('staff'))),
		appointmentsOnly: v.optional(v.boolean())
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
		for (const range of ranges) {
			for await (const appointment of boundedIntegrityRows(range)) {
				const occupiedUntil = blocksTime(appointment) ? appointment.blockedUntil : appointment.end;
				if (occupiedUntil > args.from && (!selected || selected.has(appointment.staffId))) inRange.push(appointment);
				if (inRange.length > 2000) refuse('refused', 'Too many appointments to show safely. Narrow the calendar range.');
			}
		}
		inRange.sort((a, b) => a.start - b.start);
		const activeRows = await ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active')).take(MAX_ACTIVE_CALENDAR_STAFF + 1);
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
		const appointments = inRange.filter((appointment) => staffSet.has(appointment.staffId));
		if (args.appointmentsOnly) {
			return { staff: [], services: [], appointments, blocks: [], shifts: [], patternHistory: [] };
		}
		const services = await ctx.db.query('services').take(201);
		if (services.length > 200) refuse('refused', 'Too many services to show safely. Contact support.');
		const blocks: ScheduleBlock[] = [];
		// Working time from the roster (override or weekly pattern), so calendars can shade off-hours.
		const patternHistory: Array<{ staffId: Id<'staff'>; date: string; known: boolean; knownFrom: string }> = [];
		const shifts: Array<{ staffId: Id<'staff'>; start: number; end: number }> = [];
		const clip = (start: number, end: number) => (start < args.to && end > args.from ? { start: Math.max(start, args.from), end: Math.min(end, args.to) } : null);
		for (const person of staff) {
			for (const { date, plan, override, patternHistoryKnown, patternKnownFrom } of await scheduleDays(ctx, person, args.from, args.to)) {
				patternHistory.push({ staffId: person._id, date, known: patternHistoryKnown, knownFrom: patternKnownFrom });
				for (const [start, end] of planWorking(date, plan)) {
					const range = clip(start, end);
					if (range) shifts.push({ staffId: person._id, ...range });
				}
				for (const block of plan.breaks) {
					const range = clip(localDateTimeUtc(date, block.start), localDateTimeUtc(date, block.end));
					// The date, the break as stored and the whole day's plan, so an edit can be checked against what was shown.
					if (range) blocks.push({ staffId: person._id, ...range, label: block.label, kind: 'break', date, original: block, plan, override });
				}
			}
			for await (const row of overlappingTimeOff(ctx, person._id, args.from, args.to)) {
				blocks.push({ staffId: person._id, start: Math.max(row.start, args.from), end: Math.min(row.end, args.to), label: row.label, kind: 'time_off', timeOff: row });
			}
		}
		return { staff, services, appointments, blocks, shifts, patternHistory };
	}
});

/**
 * Open times, each with `autoStaffId`: who `createAppointment` picks when no staff is given
 * (least appointments that day, then by name), so the dialog can preview the assignment.
 */
export const findOpenSlots = adminQuery({
	args: { serviceId: v.id('services'), durationMin: v.optional(v.number()), date: v.string(), staffId: v.optional(v.id('staff')) },
	handler: async (ctx, args) => {
		const service = await ctx.db.get(args.serviceId);
		if (!service) return [];
		const option = findServiceOption(service, args.durationMin);
		if (!option) return [];
		const day = localDayRange(args.date);
		const occupyMs = blockMinutes(option.durationMin, service.bufferMin) * MINUTE;
		const staffId = args.staffId;
		if (staffId && args.date <= resortLocalParts(Date.now()).date) {
			const person = await ctx.db.get(staffId);
			if (!person) return [];
			const canBookFuture = person.status === 'active' && service.status === 'active' && service.staffIds.includes(staffId);
			const slots = await adminStarts(ctx, [person], args.date, occupyMs);
			return slots
				.filter(slot => canBookFuture || slot.start + occupyMs <= Date.now())
				.map(slot => ({ ...slot, autoStaffId: staffId }));
		}
		if (service.status !== 'active') return [];
		const staff = await activeServiceStaff(ctx, service, staffId);
		const { slots, appointmentCounts } = await serviceDayAvailability(ctx, staff, day, occupyMs);
		if (staffId) return slots.map(slot => ({ ...slot, autoStaffId: staffId }));
		const names = new Map(staff.map(person => [person._id, person.name]));
		const order = (a: Id<'staff'>, b: Id<'staff'>) => appointmentCounts.get(a)! - appointmentCounts.get(b)!
			|| names.get(a)!.localeCompare(names.get(b)!) || a.localeCompare(b);
		return slots.map((slot) => ({ ...slot, autoStaffId: [...slot.staffIds].sort(order)[0] }));
	}
});

const NEXT_SLOT_DAYS = 14;

/**
 * The first future open start after `afterDate` for the same service, length and (optional) staff choice
 * as findOpenSlots, searching at most 14 days; `through` names the last date searched.
 */
export const findNextOpenSlot = adminQuery({
	args: { serviceId: v.id('services'), durationMin: v.optional(v.number()), afterDate: v.string(), staffId: v.optional(v.id('staff')) },
	handler: async (ctx, args) => {
		const today = resortLocalParts(Date.now()).date;
		const first = addDays(args.afterDate < today ? today : args.afterDate, args.afterDate < today ? 0 : 1);
		const through = addDays(first, NEXT_SLOT_DAYS - 1);
		const service = await ctx.db.get(args.serviceId);
		const option = service ? findServiceOption(service, args.durationMin) : null;
		if (!service || !option || service.status !== 'active') return { slot: null, from: first, through };
		const staff = await activeServiceStaff(ctx, service, args.staffId);
		if (!staff.length) return { slot: null, from: first, through };
		const occupyMs = blockMinutes(option.durationMin, service.bufferMin) * MINUTE;
		for (let date = first; date <= through; date = addDays(date, 1)) {
			const { slots } = await serviceDayAvailability(ctx, staff, localDayRange(date), occupyMs);
			if (slots.length) return { slot: { date, start: slots[0].start }, from: first, through };
		}
		return { slot: null, from: first, through };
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

export const previewAppointmentTime = adminQuery({
	args: { serviceId: v.id('services'), durationMin: v.optional(v.number()), staffId: v.id('staff'), start: v.number(), appointmentId: v.optional(v.id('appointments')) },
	handler: async (ctx, args) => {
		try { assertAppointmentStart(args.start, { kind: 'admin_historical' }); }
		catch (error) { return { warnings: [], needsReason: false, problem: error instanceof Error ? error.message : 'Choose a valid service time' }; }
		const service = await ctx.db.get(args.serviceId);
		const person = await ctx.db.get(args.staffId);
		if (!service || !person) refuse('not_found', 'Staff or service not found');
		const appointment = args.appointmentId ? await loadAppointment(ctx, args.appointmentId) : null;
		let occupied;
		if (appointment?.serviceId === args.serviceId && args.durationMin === undefined) {
			occupied = appointment.blockedUntil - appointment.start;
		} else {
			const option = findServiceOption(service, args.durationMin);
			if (!option) return { warnings: [], needsReason: false, problem: 'This duration is no longer offered. Choose another length.' };
			occupied = blockMinutes(option.durationMin, service.bufferMin) * MINUTE;
		}
		if (args.start + occupied > Date.now()) {
			let problem: string | null = null;
			if ((!appointment || args.staffId !== appointment.staffId) && (service.status !== 'active' || !service.staffIds.includes(args.staffId))) problem = 'Choose an active service and a currently assigned staff member for current or future work.';
			if ((!appointment || blocksTime(appointment)) && (person.status !== 'active' || (await staffBusyRanges(ctx, person, args.start, args.start + occupied, appointment?._id)).length)) problem = 'The staff member is not available for the full service and turnaround. Choose another time or correct the conflicting schedule first.';
			return { warnings: [], needsReason: false, problem };
		}
		return { ...await historicalWarnings(ctx, person, service, args.start, args.start + occupied, appointment?._id), problem: null };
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
		if (!blocker) return { ...none, problem: null };
		const extraMin = Math.floor((blocker.start - appointment.blockedUntil) / MINUTE / TURNAROUND_STEP_MIN) * TURNAROUND_STEP_MIN;
		return { problem: null, blocker, maxMin: turnaroundMinutes(appointment) + extraMin };
	}
});

export const listAppointmentHistoryPage = adminQuery({
	args: { appointmentId: v.id('appointments'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		assertPageSize(args.paginationOpts.numItems);
		return await appointmentHistoryPage(ctx, args.appointmentId, args.paginationOpts);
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
		const now = Date.now();
		return { ...result, page: result.page.filter(row => args.range === 'all' || (args.range === 'past' ? row.end <= now : row.end > now)) };
	}
});

/** Open start times for moving this appointment, keeping its length and turnaround; it doesn't block itself. */
export const rescheduleOptions = adminQuery({
	args: { appointmentId: v.id('appointments'), date: v.string() },
	handler: async (ctx, args) => {
		const appointment = await loadAppointment(ctx, args.appointmentId);
		const service = await ctx.db.get(appointment.serviceId);
		const historicalDate = args.date <= resortLocalParts(Date.now()).date;
		const staff = historicalDate ? await boundedStaff(ctx) : service
			? (await Promise.all([...new Set([...service.staffIds, appointment.staffId])].map(id => ctx.db.get(id)))).filter((person): person is Doc<'staff'> => !!person && (person.status === 'active' || person._id === appointment.staffId)) : [];
		const starts = await adminStarts(ctx, staff, args.date, appointment.blockedUntil - appointment.start, appointment._id, !blocksTime(appointment));
		const slots = starts.map(slot => slot.start + appointment.blockedUntil - appointment.start <= Date.now() ? slot : { ...slot, staffIds: slot.staffIds.filter(id => id === appointment.staffId || service?.staffIds.includes(id)) }).filter(slot => slot.staffIds.length);
		return { staff: staff.map(({ _id, name }) => ({ _id, name })), slots };
	}
});

export const getAppointmentFinancials = adminQuery({
 args: { appointmentId: v.id('appointments') },
 handler: async (ctx, args) => {
  return await appointmentFinancials(ctx, await loadAppointment(ctx, args.appointmentId));
 }
});
