import { syncServiceUse } from './serviceSupplies';
import { deliveryCostVersion } from './costSchedule';
import { MAX_TIME_OFF_DAYS } from '../../shared/timeOff';
import type { DayPlan } from '../../shared/serviceScheduleTypes';
import { type Range, blocksTime, localDateTimeUtc, localDayRange, mergeRanges, effectivePlan, planBusy, planWorking } from '../../shared/schedule';
import { addDays as nextLocalDate } from '../../shared/dates';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import { notifyAppointment, notifyStaff, chatGuestDetails, guestDetailFields } from '../../notifications/model';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import type { WhatsappRefused, WhatsappUpdates } from '../../shared/notifications/types';
import { requireAdmin } from '../../auth/model';
import { demoCode } from '../../shared/codes';
import { ensureLinkedOrder, markCustomerValueStale } from '../../pos/model';
import { assertValidEmail } from '../../shared/validation';
import type { IntakeAnswers } from '../../shared/intakeRules';
import { resolveAppointmentIntake } from '../../settings/model';
import { DAY_MS, resortLocalParts, resortTime24 } from '../../shared/time';
import type { RangedPrice } from '../../shared/rangedPrice';
import { APPOINTMENT_HOLD_MS, buildServiceRangeOffer } from '../../shared/serviceRange';
import { patternForDate, patternsForRange } from './rosterHistory';
import { validateAppointmentIntake } from './intake';
import { assertServiceOptionMatch, resolveServiceOption } from './serviceCatalog';
import { refuse } from '../../shared/refuse';
import { bookingWindow } from '../../shared/appointmentWindow';
import { addOnsChanges, appointmentAddOnsMinutes, notFreeForExtra, type ExpectedAddOns } from '../../shared/serviceAddOns';
import { requireAppointmentAddOns } from './addOns';
import { appendRecordHistory } from '../../audit/model';
import { bedSteps, bedsClosed, bedsShort, type BedRule } from '../../shared/beds';
import { firstPlace, fitsAt, freeStretches, START_STEP_MS, type Choosing, type Therapist } from '../../shared/places';
import { payPlanProblem, type PayPlan } from '../../shared/payPlan';
import { serviceOptions } from '../../shared/serviceOptions';
import { getEffectiveSettings } from '../../settings/model';
import { APPOINTMENT_LOOKBACK, appointmentsAround, assertBedsFree, bedsFor, bedTimes, blocksStaffTime, boundedIntegrityRows, SLOT_CONFLICT } from './beds';

const MINUTE = 60_000;

export { APPOINTMENT_LOOKBACK, boundedIntegrityRows, SLOT_CONFLICT };

export const TIME_OFF_LOOKBACK = MAX_TIME_OFF_DAYS * DAY_MS;

export type Slot = { start: number; staffIds: Id<'staff'>[] };

type ReadCtx = QueryCtx | MutationCtx;

/** Time off overlapping [from, to). Count even expired candidates against the read limit. */
export async function* overlappingTimeOff(ctx: Pick<ReadCtx, 'db'>, staffId: Id<'staff'>, from: number, to: number) {
	const rows = ctx.db.query('staffTimeOff').withIndex('by_staff_start', (q) =>
		q.eq('staffId', staffId).gt('start', from - TIME_OFF_LOOKBACK).lt('start', to)
	);
	for await (const row of boundedIntegrityRows(rows)) {
		if (row.end > from) yield row;
	}
}

export function assertAppointmentStart(start: number, policy?: AdminHistoricalPolicy): void {
	const historical = Boolean(policy && start < Date.now());
	if (!Number.isSafeInteger(start) || (!policy && start < Date.now()) || start % (historical ? MINUTE : 15 * MINUTE) !== 0) {
		refuse('refused', historical ? 'Historical start must be a valid whole-minute time' : 'Start must be a future 15-minute time');
	}
}

/** Only passed explicitly by an authenticated admin endpoint. Public/chat callers omit it. */
export type AdminHistoricalPolicy = {
	kind: 'admin_historical';
	reason?: string;
	/** The actor the caller has already checked permission for; never empty. Without it an admin account is required. */
	checkedActor?: string;
	/** A time that has already ended is recorded as completed unless this is 'refuse'. */
	ended?: 'record' | 'refuse';
};

/** Retrospective evidence is not today's roster. Overlaps need a deliberate, logged explanation. */
export async function historicalWarnings(ctx: ReadCtx, staff: Doc<'staff'>, service: Doc<'services'>, start: number, blockedUntil: number, ignoreAppointmentId?: Id<'appointments'>) {
	const { days, busy, appointmentOverlap } = await staffAvailability(ctx, staff, start, blockedUntil, idList(ignoreAppointmentId));
	const warnings: string[] = [];
	if (days.some(day => !day.patternHistoryKnown)) warnings.push('The weekly roster for this earlier date is unknown; the earliest observed pattern is shown. Verify the historical schedule.');
	if (staff.status !== 'active') warnings.push('Staff member is archived.');
	if (service.status !== 'active') warnings.push('Service is archived.');
	if (!service.staffIds.includes(staff._id)) warnings.push('Current service assignments do not confirm this historical assignment; verify who actually performed the work.');
	if (busy.length) warnings.push('The current roster, breaks, time off or appointment records do not show this entire time as available. These are not proof of the historical roster.');
	if (appointmentOverlap) warnings.push('Another appointment overlaps this historical time. Explain the correction before saving.');
	return { warnings, needsReason: appointmentOverlap };
}

/** Roster overrides for one person, keyed by date, in [firstDate, lastDate]. */
export async function staffDayOverrides(ctx: ReadCtx, staffId: Id<'staff'>, firstDate: string, lastDate: string) {
	const rows = new Map<string, Doc<'staffDays'>>();
	for await (const row of boundedIntegrityRows(ctx.db.query('staffDays').withIndex('by_staff_date', (q) =>
		q.eq('staffId', staffId).gte('date', firstDate).lte('date', lastDate)
	))) {
		rows.set(row.date, row);
	}
	return rows;
}

/** Each local date touched by [from, to), with the plan in force. */
export async function scheduleDays(ctx: ReadCtx, staff: Doc<'staff'>, from: number, to: number) {
	const days: Array<{ date: string; plan: DayPlan; override: boolean; patternHistoryKnown: boolean; patternKnownFrom: string }> = [];
	if (to <= from) return days;
	const first = resortLocalParts(from).date;
	const last = resortLocalParts(to - 1).date;
	const [overrides, patterns] = await Promise.all([
		staffDayOverrides(ctx, staff._id, first, last),
		patternsForRange(ctx, [staff], first, last)
	]);
	const resolve = patterns.get(staff._id)!;
	for (let date = first; date <= last; date = nextLocalDate(date)) {
		const evidence = resolve(date);
		days.push({ date, plan: effectivePlan(evidence.pattern, date, overrides.get(date)), override: overrides.has(date),
		 patternHistoryKnown: overrides.has(date) || evidence.historyKnown, patternKnownFrom: evidence.knownFrom });
	}
	return days;
}

const idList = (ids?: Id<'appointments'> | readonly Id<'appointments'>[]) => ids === undefined ? [] : typeof ids === 'string' ? [ids] : ids;

/** Gather availability and assignment evidence in one pass over each staff member's schedule. */
async function staffAvailability(
		ctx: ReadCtx,
		staff: Doc<'staff'>,
		from: number,
		to: number,
		ignore: readonly Id<'appointments'>[] = [],
		/** Everybody's appointments around this time, when they are read already. */
		read?: readonly Doc<'appointments'>[],
		/** The time an appointment holds already: time off that came over it later is not in its way. */
		held?: Range
) {
	const days = await scheduleDays(ctx, staff, from, to);
	const busy: Range[] = [];
	/** When the appointments that hold them start, those before `from` too. */
	const starts: number[] = [];
	let appointmentOverlap = false;
	if (to <= from) return { days, busy, starts, appointmentOverlap };
	// A roster override replaces the weekly pattern for its date.
	for (const { date, plan } of days) {
		for (const [start, end] of planBusy(date, plan)) {
			if (start < to && end > from) busy.push([Math.max(start, from), Math.min(end, to)]);
		}
	}

	for await (const row of overlappingTimeOff(ctx, staff._id, from, to)) {
		busy.push(...freeStretches(held ? [held] : [], [Math.max(row.start, from), Math.min(row.end, to)]));
	}
	const now = Date.now();
	const add = (row: Doc<'appointments'>) => {
		if (ignore.includes(row._id) || !blocksStaffTime(row, to, now)) return;
		starts.push(row.start);
		if (row.blockedUntil > from) {
			appointmentOverlap = true;
			busy.push([Math.max(row.start, from), Math.min(row.blockedUntil, to)]);
		}
	};
	if (read) for (const row of read) { if (row.staffId === staff._id) add(row); }
	else for await (const row of boundedIntegrityRows(ctx.db.query('appointments').withIndex('by_staff_start', (q) =>
		q.eq('staffId', staff._id).gte('start', from - APPOINTMENT_LOOKBACK).lt('start', to)
	))) add(row);
	return { days, busy: mergeRanges(busy), starts, appointmentOverlap };
}

export type StaffBlocker = { kind: 'appointment' | 'time_off' | 'off_shift'; start: number };

/** The earliest thing that makes this person unavailable within [from, to), by kind; null when free. */
export async function firstStaffBlocker(ctx: ReadCtx, staff: Doc<'staff'>, from: number, to: number, ignoreAppointmentId?: Id<'appointments'>): Promise<StaffBlocker | null> {
	if (to <= from) return null;
	let first: StaffBlocker | null = null;
	const consider = (kind: StaffBlocker['kind'], start: number, end: number) => {
		if (start >= to || end <= from) return;
		const at = Math.max(start, from);
		if (!first || at < first.start) first = { kind, start: at };
	};
	for (const { date, plan } of await scheduleDays(ctx, staff, from, to)) {
		for (const [start, end] of planBusy(date, plan)) consider('off_shift', start, end);
	}
	for await (const row of overlappingTimeOff(ctx, staff._id, from, to)) consider('time_off', row.start, row.end);
	const now = Date.now();
	for await (const row of boundedIntegrityRows(ctx.db.query('appointments').withIndex('by_staff_start', (q) =>
		q.eq('staffId', staff._id).gte('start', from - APPOINTMENT_LOOKBACK).lt('start', to)
	))) {
		if (row._id !== ignoreAppointmentId && blocksStaffTime(row, to, now)) consider('appointment', row.start, row.blockedUntil);
	}
	return first;
}

/** All unavailable time within [from, to), including the gaps around working hours. `held`: as for `heldTime`. */
export async function staffBusyRanges(ctx: ReadCtx, staff: Doc<'staff'>, from: number, to: number, ignore?: Id<'appointments'> | readonly Id<'appointments'>[], held?: Range) {
	return (await staffAvailability(ctx, staff, from, to, idList(ignore), undefined, held)).busy;
}

/**
 * The time a booking holds already, for a change that leaves it there. Time off is saved also over bookings: they
 * stay until somebody gives them to others (private/cover), and their price, length or status can still be put
 * right. A cancelled one holds nothing: to bring it back is to book somebody new.
 */
export const heldTime = (appointment: Doc<'appointments'>): Range | undefined => blocksTime(appointment) ? [appointment.start, appointment.blockedUntil] : undefined;

export async function assertStaffFree(
		ctx: ReadCtx,
		staff: Doc<'staff'>,
		start: number,
		blockedUntil: number,
		ignore?: Id<'appointments'> | readonly Id<'appointments'>[],
		held?: Range
): Promise<void> {
	if (staff.status !== 'active' || (await staffBusyRanges(ctx, staff, start, blockedUntil, ignore, held)).length) {
		refuse('refused', SLOT_CONFLICT);
	}
}

/**
 * A time that runs past the shift it starts in, said so the desk can act: when that shift ends, and the day
 * whose hours to change. `end` is when the service is over, `until` when its turnaround is. Null otherwise.
 * A shift to 24:00 goes on into a next day that starts at 00:00.
 */
export async function pastShiftEnd(ctx: ReadCtx, staff: Doc<'staff'>, start: number, end: number, until: number) {
	const days = await scheduleDays(ctx, staff, start, until);
	const shift = mergeRanges(days.flatMap(({ date, plan }) => planWorking(date, plan))).find(([from, to]) => from <= start && start < to);
	if (!shift || until <= shift[1]) return null;
	const turnaround = end <= shift[1] ? `, before the ${Math.round((until - end) / 60_000)} min turnaround is over` : '';
	return { problem: `${staff.name}’s shift ends at ${resortTime24(shift[1])}${turnaround}.`, shiftDay: resortLocalParts(shift[1]).date };
}

export type RailBlock = { start: number; end: number; label: string };

/**
 * One person's working day for the Day rail: from their first shift's start to their last shift's end,
 * and what already fills it (gaps between shifts, breaks, time off and bookings with their turnaround),
 * each labelled. Null when they don't work that date.
 */
export async function staffDayRail(ctx: ReadCtx, staff: Doc<'staff'>, date: string, moving?: Id<'appointments'>): Promise<{ workStart: number; workEnd: number; blocks: RailBlock[] } | null> {
	const [dayStart, dayEnd] = localDayRange(date);
	const plan = (await scheduleDays(ctx, staff, dayStart, dayEnd))[0]?.plan;
	const shifts = plan ? planWorking(date, plan) : [];
	if (!plan || !shifts.length) return null;
	const workStart = shifts[0][0];
	const workEnd = shifts[shifts.length - 1][1];
	const blocks: RailBlock[] = [];
	for (let i = 1; i < shifts.length; i++) blocks.push({ start: shifts[i - 1][1], end: shifts[i][0], label: 'Off' });
	for (const block of plan.breaks) blocks.push({ start: localDateTimeUtc(date, block.start), end: localDateTimeUtc(date, block.end), label: block.label });
	for await (const row of overlappingTimeOff(ctx, staff._id, workStart, workEnd)) blocks.push({ start: row.start, end: row.end, label: row.label });
	const now = Date.now();
	for await (const row of boundedIntegrityRows(ctx.db.query('appointments').withIndex('by_staff_start', (q) =>
		q.eq('staffId', staff._id).gte('start', workStart - APPOINTMENT_LOOKBACK).lt('start', workEnd)
	))) {
		if (row._id !== moving && row.blockedUntil > workStart && blocksStaffTime(row, workEnd, now)) blocks.push({ start: row.start, end: row.blockedUntil, label: 'Booked' });
	}
	// Time off over several days and a late booking's turnaround stop at the working day's edges.
	const clamped = blocks.filter(block => block.start < workEnd && block.end > workStart)
		.map(block => ({ ...block, start: Math.max(block.start, workStart), end: Math.min(block.end, workEnd) }));
	return { workStart, workEnd, blocks: clamped.sort((a, b) => a.start - b.start) };
}

/** What is looked for on a day, and who asks. */
export type SlotAsk = {
	/** How long a therapist is taken: the service, its add-ons and the turnaround. */
	occupyMs: number;
	/** `bedsFor` the service. */
	beds: BedRule | null;
	/** Appointments being moved: they are not in their own way. */
	moving?: readonly Doc<'appointments'>[];
	/** The earliest start; now, unless said. */
	since?: number;
	/** A guest online or in a chat asks, not staff. */
	guest?: boolean;
	/** Set to choose between the therapists too (`therapists` in the answer): reads as far around the day as a small hole can reach. */
	choosing?: Choosing;
};

/** Which therapist or place comes first: the rule from Settings, and the shortest massage on sale with its turnaround. */
export async function choosingFor(ctx: ReadCtx): Promise<Choosing> {
	const [{ bookingRules }, services] = await Promise.all([getEffectiveSettings(ctx), ctx.db.query('services').withIndex('by_status', q => q.eq('status', 'active')).take(200)]);
	const minutes = services.flatMap(service => serviceOptions(service).map(option => option.durationMin + service.bufferMin));
	return { rule: bookingRules.firstPlace, shortestMs: minutes.length ? Math.min(...minutes) * MINUTE : 0 };
}

/**
 * What is known about each day in `days` (in time order, within a week or so), from one read per therapist:
 * when each is free, how many massages start that day, and whether anybody works. `everybody`: also who
 * uses a bed when, from one read of all appointments, which then serves the therapists too. `around`: how
 * far outside the day a small hole still matters.
 */
export async function readDays(ctx: ReadCtx, staff: Doc<'staff'>[], days: readonly Range[], { occupyMs, moving = [], around = 0, everybody = false }: {
	occupyMs: number; moving?: readonly Doc<'appointments'>[]; around?: number; everybody?: boolean;
}) {
	const last = days[days.length - 1];
	const from = days[0][0] - around;
	// Only read into the next day as far as the final possible start could occupy.
	const to = Math.max(last[1], last[1] - START_STEP_MS + occupyMs) + around;
	const all = everybody ? await appointmentsAround(ctx, from, to) : undefined;
	const ids = moving.map(row => row._id);
	const [availability, inUse, held] = await Promise.all([
		Promise.all(staff.map(person => staffAvailability(ctx, person, from, to, ids, all))),
		all ? bedTimes(ctx, all.filter(row => !ids.includes(row._id)), to).then(bedSteps) : [],
		all ? bedTimes(ctx, moving, to) : [],
	]);
	const free = availability.map(({ busy }) => freeStretches(busy, [from, to]));
	return days.map(([dayStart, dayEnd]) => {
		const date = resortLocalParts(dayStart).date;
		const starts: number[] = [];
		for (let start = dayStart; start < dayEnd; start += START_STEP_MS) starts.push(start);
		const therapists = staff.map((person, i): Therapist<Id<'staff'>> => ({
			id: person._id, name: person.name,
			massages: availability[i].starts.filter(start => start >= dayStart && start < dayEnd).length,
			free: free[i].filter(([a, b]) => b > dayStart && a < dayEnd),
		}));
		const plans = availability.map(person => person.days.find(day => day.date === date)?.plan);
		return { date, starts, therapists, plans, rostered: plans.some(plan => plan?.shifts.length), inUse, held };
	});
}

/**
 * Future 15-minute starts of one day for one person, with who is free then. A start that is short of beds is
 * left out where Settings says so. For people who come together, and for a week: private/places.ts.
 */
export async function serviceDayAvailability(ctx: ReadCtx, staff: Doc<'staff'>[], day: Range, { occupyMs, beds, moving, since = Date.now(), guest = false, choosing }: SlotAsk) {
	const closed = beds !== null && bedsClosed(beds, guest);
	const [{ starts, therapists, rostered, inUse, held }] = await readDays(ctx, staff, [day], { occupyMs, moving, around: choosing?.shortestMs, everybody: closed });
	const slots: Slot[] = [];
	for (const start of starts) {
		if (start < since || (closed && bedsShort(beds.have, inUse, [[start, start + occupyMs]], held))) continue;
		const staffIds = therapists.filter(person => fitsAt(person, start, occupyMs)).map(person => person.id);
		if (staffIds.length) slots.push({ start, staffIds });
	}
	return { slots, therapists, rostered };
}

/** Who is chosen at this start: the same rule in the form's preview, the ways out it offers and the save. */
export function therapistFor(slot: Slot, therapists: readonly Therapist<Id<'staff'>>[], occupyMs: number, choosing: Choosing): Id<'staff'> | undefined {
	return firstPlace([{ occupyMs, can: slot.staffIds }], therapists, [slot.start], choosing)?.staffIds[0];
}

/** 15-minute starts on a date from `since` (now, unless said), each with the people free from then. */
export async function openStarts(ctx: ReadCtx, staff: Doc<'staff'>[], date: string, ask: SlotAsk) {
	return (await serviceDayAvailability(ctx, staff, localDayRange(date), ask)).slots;
}

export async function activeServiceStaff(
		ctx: ReadCtx,
		service: Doc<'services'>,
		staffId?: Id<'staff'>
): Promise<Doc<'staff'>[]> {
	const ids = staffId ? (service.staffIds.includes(staffId) ? [staffId] : []) : service.staffIds;
	return (await Promise.all(ids.map((id) => ctx.db.get(id))))
		.filter((person): person is Doc<'staff'> => person?.status === 'active');
}

/** No open slots means fully booked only if an eligible person has a shift on this date. */
export async function serviceRostered(ctx: ReadCtx, staff: Doc<'staff'>[], date: string): Promise<boolean> {
	for (const person of staff) {
		const override = await ctx.db.query('staffDays').withIndex('by_staff_date', (q) => q.eq('staffId', person._id).eq('date', date)).unique();
		if (effectivePlan((await patternForDate(ctx, person, date)).pattern, date, override).shifts.length) return true;
	}
	return false;
}

export type AppointmentInput = {
	serviceId: Id<'services'>;
	durationMin?: number;
	/** Spa add-ons, one of each; none for a range-priced service. */
	addOnIds?: Id<'serviceAddOns'>[];
	/** The add-ons' minutes and price staff reviewed; refused when they changed since. */
	expectedAddOns?: ExpectedAddOns;
	expectedPrice?: number;
	expectedRange?: RangedPrice | null;
	intakeRevision?: string;
	intakeAnswers?: IntakeAnswers;
	contactOnlyChatQuote?: boolean;
	start: number;
	staffId?: Id<'staff'>;
	/** The therapist the guest asked for, which isn't always who was free. */
	askedStaffId?: Id<'staff'>;
	guestName: string;
	guestPhone: string;
	guestEmail?: string;
	notes?: string;
	bookingId?: Id<'bookings'>;
	/** How it will be paid: a plan only. */
	payPlan?: PayPlan;
	/** Derived by the caller from verified self-attendance, never a booking contact. */
	attendeeId?: Id<'customers'>;
	chatSessionId?: Id<'conversations'>;
	rebookedFromId?: Id<'appointments'>;
	/** The language staff chose to write to the guest in. */
	guestLocale?: MessageLanguage;
	/** A language noticed earlier; else the chat's is noticed. */
	noticedLocale?: MessageLanguage;
	guestTimeZone?: string;
	/** A yes the guest already gave, or that staff took away. */
	whatsappUpdates?: WhatsappUpdates;
	whatsappRefused?: WhatsappRefused;
	source: Doc<'appointments'>['source'];
	/** Who created it (an admin's email), recorded on its order. Defaults to the channel. */
	actor?: string;
};

/** Admin appointments may reserve a slot before guest details are known. Chat bookings still require contact details. */
export function guestDetails(input: { guestName: string; guestPhone: string; guestEmail?: string; notes?: string }, { requireContact = true } = {}) {
	const guestName = input.guestName.trim();
	const guestPhone = input.guestPhone.trim();
	const guestEmail = input.guestEmail?.trim() || undefined;
	const notes = input.notes?.trim() || undefined;
	if (requireContact && !guestName) refuse('refused', 'Guest name is required');
	if (requireContact && !guestPhone) refuse('refused', 'Guest phone is required');
	if (guestEmail) assertValidEmail(guestEmail);
	if (notes && notes.length > 2000) refuse('refused', 'Notes must be at most 2000 characters');
	return { guestName, guestPhone, guestEmail, notes };
}

/**
 * The exact-lookup forms stored with an appointment's guest details (schema `guestPhoneDigits`).
 * `guestPhoneDigits` is always written ('' for no phone) so a missing value only ever means a row
 * saved before these fields; `guestEmailNormalized` is cleared when the email is removed.
 */
export function appointmentLookupFields(guest: { guestPhone: string; guestEmail?: string }) {
	return {
		guestPhoneDigits: guest.guestPhone.replace(/\D/g, ''),
		guestEmailNormalized: guest.guestEmail?.trim().toLowerCase() || undefined
	};
}

/** The therapist a booking gets when nobody asked for one, as every screen marks them; undefined when nobody is free. */
async function freeTherapist(ctx: MutationCtx, candidates: Doc<'staff'>[], start: number, blockedUntil: number): Promise<Doc<'staff'> | undefined> {
	const occupyMs = blockedUntil - start;
	if (candidates.length < 2) return candidates.length && !(await staffBusyRanges(ctx, candidates[0], start, blockedUntil)).length ? candidates[0] : undefined;
	const choosing = await choosingFor(ctx);
	const day = localDayRange(resortLocalParts(start).date);
	const { therapists } = await serviceDayAvailability(ctx, candidates, day, { occupyMs, beds: null, choosing });
	const id = firstPlace([{ occupyMs, can: candidates.map(person => person._id) }], therapists, [start], choosing)?.staffIds[0];
	return candidates.find(person => person._id === id);
}

export async function createAppointmentRecord(ctx: MutationCtx, input: AppointmentInput, policy?: AdminHistoricalPolicy) {
	if (policy?.checkedActor !== undefined && !policy.checkedActor.trim()) refuse('not_authorized', 'Not authorized');
	const admin = policy && policy.checkedActor === undefined ? await requireAdmin(ctx) : null;
	assertAppointmentStart(input.start, policy);
	const { guestName, guestPhone, guestEmail, notes } = guestDetails(input, { requireContact: input.source !== 'admin' || Boolean(input.chatSessionId) });
	const { payPlan } = input, unpayable = payPlanProblem(payPlan, input);
	if (unpayable) refuse('refused', unpayable);
	const service = await ctx.db.get(input.serviceId);
	if (!service) refuse('refused', 'Service unavailable');
	const option = resolveServiceOption(service, input.durationMin);
	assertServiceOptionMatch(option, service.currency, input.expectedPrice, input.expectedRange);
	const addOns = await requireAppointmentAddOns(input.expectedAddOns, ctx, service, input.addOnIds ?? [], { serviceMin: option.durationMin, turnaroundMin: service.bufferMin });
	const addOnsMin = appointmentAddOnsMinutes({ addOns });
	// The service and its add-on minutes, then the turnaround.
	const { end, blockedUntil } = bookingWindow(input.start, option.durationMin + addOnsMin, service.bufferMin);
	const historical = Boolean(policy && blockedUntil <= Date.now());
	if (!historical && service.status !== 'active') refuse('refused', 'Service unavailable');
	if (historical && !input.staffId) refuse('refused', 'Choose the staff member who actually performed the historical service');
	const completed = policy && input.source === 'admin' && end < Date.now();
	if (completed && policy.ended === 'refuse') refuse('refused', 'This time is already over. Choose a later time.');
	const intake = completed || input.contactOnlyChatQuote ? null : await resolveAppointmentIntake(ctx, service);
	if (intake && input.intakeRevision !== undefined && intake.revision !== input.intakeRevision) {
		refuse('refused', 'The service questions changed. Review the current questions before booking.');
	}
	if (!intake && Object.keys(input.intakeAnswers ?? {}).length) refuse('refused', 'Remove answers for questions that do not apply.');
	const audience = input.source === 'admin' ? 'desk' : 'chat';
	const bookingAnswers = intake ? validateAppointmentIntake(intake.fields, audience, input.intakeAnswers ?? {}) : {};
	if (input.askedStaffId && !await ctx.db.get(input.askedStaffId)) refuse('refused', 'Staff member not found');
	const historicalStaff = historical && input.staffId ? await ctx.db.get(input.staffId) : null;
	const candidates = historical ? (historicalStaff ? [historicalStaff] : []) : await activeServiceStaff(ctx, service, input.staffId);
	if (input.staffId && !candidates.length) refuse('refused', 'Staff member is not available for this service');
	const chosen = historical ? candidates[0]
		: input.staffId ? ((await staffBusyRanges(ctx, candidates[0], input.start, blockedUntil)).length ? undefined : candidates[0])
			: await freeTherapist(ctx, candidates, input.start, blockedUntil);
	if (!chosen) {
		// The person asked for is free for the service alone: name the add-on minutes that don't fit.
		const person = input.staffId && !historical && addOnsMin ? candidates[0] : undefined;
		const base = bookingWindow(input.start, option.durationMin, service.bufferMin);
		if (person && !(await staffBusyRanges(ctx, person, input.start, base.blockedUntil)).length) refuse('refused', notFreeForExtra(person.name, addOnsMin));
		// The desk is told that a shift ends; guests keep the one sentence their pages know.
		const past = input.source === 'admin' && input.staffId && !historical ? await pastShiftEnd(ctx, candidates[0], input.start, end, blockedUntil) : null;
		refuse('refused', past?.problem ?? SLOT_CONFLICT);
	}
	// A booking without a staff policy comes from a guest: online, or in a chat.
	if (!historical) await assertBedsFree(ctx, { beds: await bedsFor(ctx, service), wanted: [[input.start, blockedUntil]], guest: !policy });
	const review = historical ? await historicalWarnings(ctx, chosen, service, input.start, blockedUntil) : { warnings: [], needsReason: false };
	const reason = policy?.reason?.trim();
	if (reason && reason.length > 500) refuse('refused', 'Reason must be at most 500 characters');
	if (review.needsReason && !reason) refuse('refused', 'Explain the historical appointment overlap before saving');
	const actor = policy?.checkedActor ?? admin?.email ?? input.actor ?? `system:${input.source}`;
	const accessToken = crypto.randomUUID();
	const lookup = appointmentLookupFields({ guestPhone, guestEmail });
	const now = Date.now();
	const status = completed ? 'completed' as const : 'booked' as const;
	const rangeOffer = option.rangedPrice
		? buildServiceRangeOffer({
			serviceId: service._id,
			serviceSlug: service.slug,
			serviceName: service.name,
			durationMin: option.durationMin,
			start: input.start,
			currency: service.currency,
			rangedPrice: option.rangedPrice,
		})
		: undefined;
	const holdExpiresAt = rangeOffer && !completed ? now + APPOINTMENT_HOLD_MS : undefined;
	const chat = input.chatSessionId ? await chatGuestDetails(ctx, input.chatSessionId) : {};
	const details = await guestDetailFields(ctx, { noticedLocale: input.noticedLocale ?? chat.locale, timeZone: input.guestTimeZone ?? chat.timeZone });
	const appointmentId = await ctx.db.insert('appointments', {
		...(status === 'completed' ? await deliveryCostVersion(ctx, service._id, end) : {}),
		...(intake ? { intakeRevision: intake.revision } : {}),
		serviceId: service._id,
		staffId: chosen._id,
		staffNameSnapshot: chosen.name, serviceNameSnapshot: service.name, createdBy: actor,
		start: input.start,
		end,
		blockedUntil,
		serviceDurationMin: option.durationMin,
		...(addOns.length ? { addOns } : {}),
		guestName,
		guestPhone,
		...(guestEmail ? { guestEmail } : {}),
		...(input.guestLocale ? { guestLocale: input.guestLocale } : {}),
		...details,
		...(input.whatsappUpdates ? { whatsappUpdates: input.whatsappUpdates } : {}),
		...(input.whatsappRefused ? { whatsappRefused: input.whatsappRefused } : {}),
		guestPhoneDigits: lookup.guestPhoneDigits,
		...(lookup.guestEmailNormalized ? { guestEmailNormalized: lookup.guestEmailNormalized } : {}),
		...(notes ? { notes } : {}),
		...(input.bookingId ? { bookingId: input.bookingId } : {}),
		...(payPlan ? { payPlan } : {}),
		...(input.askedStaffId ? { askedStaffId: input.askedStaffId } : {}),
		...(input.attendeeId ? { attendeeId: input.attendeeId } : {}),
		...(input.chatSessionId ? { chatSessionId: input.chatSessionId } : {}),
		...(input.rebookedFromId ? { rebookedFromId: input.rebookedFromId } : {}),
		source: input.source,
		status,
		amountPaid: 0, amountRefunded: 0,
		paymentStatus: 'unpaid',
		price: option.price,
		currency: service.currency,
		...(rangeOffer ? { rangeOffer } : {}),
		...(holdExpiresAt !== undefined ? { holdExpiresAt } : {}),
		confirmationCode: '',
		accessToken,
		createdAt: now
	});
	if (holdExpiresAt !== undefined) {
		await ctx.scheduler.runAt(holdExpiresAt, internal.services.maintenance.expireAppointmentHold, {
			appointmentId,
			expectedRevision: 0,
		});
	}
	if (intake?.fields.length) {
		await ctx.db.insert('appointmentIntakeAnswers', { appointmentId, subject: 'activity', snapshot: intake, bookingAnswers, revision: 1 });
	}
	const confirmationCode = demoCode('SVC', appointmentId);
	await ctx.db.patch(appointmentId, { confirmationCode });
	if (completed) await syncServiceUse(ctx, { appointmentId, confirmationCode, actor, serviceId: service._id, revision: 0 });
	// Whoever has a visit booked is not "not back".
	await markCustomerValueStale(ctx, [input.attendeeId]);
	const snapshot = { staffId: chosen._id, staffName: chosen.name, serviceId: service._id, serviceName: service.name, start: input.start, end, blockedUntil, status, paymentStatus: 'unpaid', price: option.price, currency: service.currency, ...(addOns.length ? { addOns } : {}), guestName, guestPhone, guestEmail: guestEmail ?? null, ...(notes ? { notes } : {}), ...(payPlan ? { payPlan } : {}), warnings: review.warnings };
	const audit = { appointmentId, at: Date.now(), actor, kind: 'details' as const, currencyBefore: service.currency, currencyAfter: service.currency,
		...(reason ? { reason } : {}), changes: [
			{ field: 'created', from: null, to: confirmationCode }, { field: 'staffName', from: null, to: chosen.name }, { field: 'serviceName', from: null, to: service.name },
			{ field: 'start', from: null, to: input.start }, { field: 'effectiveAt', from: null, to: input.start },
			{ field: 'end', from: null, to: end }, { field: 'blockedUntil', from: null, to: blockedUntil },
			{ field: 'status', from: null, to: status }, { field: 'paymentStatus', from: null, to: 'unpaid' },
			{ field: 'price', from: null, to: option.price }, { field: 'currency', from: null, to: service.currency },
			...addOnsChanges([], addOns),
			...(input.attendeeId ? [{ field: 'attendeeId', from: null, to: input.attendeeId }] : []),
			{ field: 'guestName', from: null, to: guestName }, { field: 'guestPhone', from: null, to: guestPhone }, { field: 'guestEmail', from: null, to: guestEmail ?? null },
			...(notes ? [{ field: 'notes', from: null, to: notes }] : []), ...(payPlan ? [{ field: 'payPlan', from: null, to: payPlan }] : []),
			...review.warnings.map(warning => ({ field: 'warning', from: null, to: warning }))
		] };
	await appendRecordHistory(ctx, { appointmentAudit: audit, entityType: 'appointment', entityId: appointmentId, actor, kind: 'created', effectiveAt: input.start, ...(reason ? { reason } : {}), after: { ...snapshot, ...(input.attendeeId ? { attendeeId: input.attendeeId } : {}) } });

	// Its order from the start (the stay's order for an appointment that is part of a stay), empty until opened at checkout.
	await ensureLinkedOrder(ctx, input.bookingId ? { bookingId: input.bookingId } : { appointmentId }, actor);
	await notifyAppointment(ctx, appointmentId);
	await notifyStaff(ctx, { type: 'appointment', appointmentId, before: null });
	return { appointmentId, staffId: chosen._id, confirmationCode, accessToken, ...(rangeOffer ? { rangeOffer } : {}), ...(holdExpiresAt !== undefined ? { holdExpiresAt } : {}) };
}
