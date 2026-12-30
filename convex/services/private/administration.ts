import { isStoredCalendarColor } from '../../shared/calendarColors';
import { assertTimeOffRange } from '../../shared/timeOff';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { attachPhotoUpload } from './photos';
import { blockMinutes, bookingWindow, serviceMinutes, turnaroundMinutes, turnaroundProblem } from '../../shared/appointmentWindow';
import { addOnLink, appointmentAddOnsMinutes, notFreeForExtra, type AppointmentAddOn, type ExpectedAddOns } from '../../shared/serviceAddOns';
import { assertNotOnOpenOrder } from '../../pos/model';
import { requireAppointmentAddOns } from './addOns';
import { type DayPlan, type RosterBreak } from '../../shared/serviceScheduleTypes';
import { initializeWeeklyPattern } from './rosterHistory';
import { assertBedsFreeFor } from './beds';
import { APPOINTMENT_LOOKBACK, boundedIntegrityRows, openStarts, staffBusyRanges, type SlotAsk } from './serviceSlots';
import { usesBed } from '../../shared/beds';
import { assertValidTime, blocksTime, localDayRange } from '../../shared/schedule';
import { serviceOptions, type ServiceOption } from '../../shared/serviceOptions';
import { assertRangedPrice, sameRangedPrice, type RangedPrice } from '../../shared/rangedPrice';
import { appointmentTermsLock, buildServiceRangeOffer, APPOINTMENT_HOLD_MS } from '../../shared/serviceRange';
import { resolveServiceOption } from './serviceCatalog';
import { refuse } from '../../shared/refuse';
import { appendRecordHistory } from '../../audit/model';

export const DAY = 86_400_000;

export const MINUTE = 60_000;

export const hour = v.object({ weekday: v.number(), start: v.string(), end: v.string() });

export const rest = v.object({ weekday: v.number(), start: v.string(), end: v.string(), label: v.string() });

export const staffStatus = v.union(v.literal('active'), v.literal('archived'));

export const serviceStatus = v.union(v.literal('active'), v.literal('archived'));

// Cancelling goes through cancelAppointment.
export const appointmentStatus = v.union(
	v.literal('arrived'), v.literal('in_service'), v.literal('completed'), v.literal('no_show')
);

export function required(value: string, label: string): string {
	const trimmed = value.trim();
	if (!trimmed) refuse('refused', `${label} is required`);
	return trimmed;
}

/** A staff colour is a calendar preset key; hex colours saved before the presets stay valid. */
export function staffColor(value: string) {
	const color = required(value, 'Color');
	if (!isStoredCalendarColor(color)) refuse('refused', 'Choose one of the calendar colours');
	return color;
}

export function validateHours(rows: Array<{ weekday: number; start: string; end: string; label?: string }>) {
	for (const row of rows) {
		if (!Number.isInteger(row.weekday) || row.weekday < 0 || row.weekday > 6) refuse('refused', 'Weekday must be 0–6');
		assertValidTime(row.start);
		assertValidTime(row.end);
		if (row.start >= row.end) refuse('refused', 'Start must be before end');
		if ('label' in row) required(row.label ?? '', 'Break label');
	}
}

function normalizeRangedPrice(range: RangedPrice): RangedPrice {
	const normalized: RangedPrice = {
		minimum: range.minimum,
		maximum: range.maximum,
		deposit: range.deposit,
		conditions: range.conditions.trim(),
		...(range.cancellationPolicy?.trim() ? { cancellationPolicy: range.cancellationPolicy.trim() } : {}),
	};
	assertRangedPrice(normalized);
	return normalized;
}

export function validateService(input: Pick<Doc<'services'>, 'options' | 'bufferMin'> & {
	durationMin?: number; price?: number; rangedPrice?: RangedPrice | null; defaultDurationMin?: number;
}) {
	const options = input.options;
	if (options && (options.length < 1 || options.length > 6 || new Set(options.map(option => option.durationMin)).size !== options.length)) {
		refuse('refused', 'Choose 1–6 distinct service durations');
	}
	const raw = options ?? [{
		durationMin: input.durationMin,
		price: input.price,
		...(input.rangedPrice ? { rangedPrice: input.rangedPrice } : {}),
	}];
	const normalized: ServiceOption[] = [];
	for (const entry of raw) {
		const { durationMin, price, rangedPrice } = entry;
		if (durationMin === undefined || !Number.isInteger(durationMin) || durationMin <= 0 || durationMin % 15 !== 0) {
			refuse('refused', 'Duration must be a positive multiple of 15 minutes');
		}
		const turnaround = turnaroundProblem(input.bufferMin, durationMin);
		if (turnaround) refuse('refused', turnaround);
		if (rangedPrice) {
			const clean = normalizeRangedPrice(rangedPrice);
			// Ranged scalar projects minimum, never a payable amount.
			normalized.push({ durationMin, price: clean.minimum, rangedPrice: clean });
		} else {
			if (price === undefined || !Number.isSafeInteger(price) || price < 0) refuse('refused', 'Price must be a nonnegative integer in satang');
			normalized.push({ durationMin, price });
		}
	}
	const selected = normalized.find(option => option.durationMin === (input.defaultDurationMin ?? input.durationMin));
	if (!selected) refuse('refused', 'Choose a default duration from the service options');
	const sorted = options ? [...normalized].sort((a, b) => a.durationMin - b.durationMin) : undefined;
	return {
		durationMin: selected.durationMin,
		price: selected.price,
		rangedPrice: selected.rangedPrice,
		options: sorted,
	};
}

export async function validateStaffIds(ctx: MutationCtx, staffIds: Id<'staff'>[]) {
	if (!staffIds.length || staffIds.length > 200 || new Set(staffIds).size !== staffIds.length) refuse('refused', 'Choose distinct staff members');
	for (const id of staffIds) {
		const person = await ctx.db.get(id);
		if (!person) refuse('not_found', 'Staff member not found');
		if (person.status !== 'active') refuse('refused', `${person.name} is archived. Restore them first or choose someone else`);
	}
}

export const appointmentCount = (n: number) => (n === 1 ? '1 upcoming appointment' : `${n} upcoming appointments`);

export const staffSnapshot = (row: Doc<'staff'>) => ({ name: row.name, role: row.role, color: row.color, status: row.status, workingHours: row.workingHours, breaks: row.breaks, archivedServiceIds: row.archivedServiceIds ?? [], hasPhoto: Boolean(row.avatarUrl) });

export const serviceSnapshot = (row: Doc<'services'>) => ({ slug: row.slug, name: row.name, description: row.description, category: row.category, durationMin: row.durationMin, bufferMin: row.bufferMin, usesBed: usesBed(row), price: row.price, ...(row.rangedPrice ? { rangedPrice: row.rangedPrice } : {}), options: serviceOptions(row), currency: row.currency, staffIds: row.staffIds, status: row.status, hasPhoto: Boolean(row.imageUrl) });

export const timeOffSnapshot = (row: Doc<'staffTimeOff'>) => ({ staffId: row.staffId, start: row.start, end: row.end, label: row.label });

export async function logStaff(ctx: MutationCtx, before: Doc<'staff'> | null, after: Doc<'staff'>, actor: string, kind: string) {
	const previous = before ? staffSnapshot(before) : null;
	const next = staffSnapshot(after);
	if (JSON.stringify(previous) !== JSON.stringify(next) || before?.avatarUrl !== after.avatarUrl) await appendRecordHistory(ctx, { entityType: 'staff', entityId: after._id, actor, kind, before: previous, after: { ...next, photoChanged: before?.avatarUrl !== after.avatarUrl } });
}

export async function logService(ctx: MutationCtx, before: Doc<'services'> | null, after: Doc<'services'>, actor: string, kind: string) {
	const previous = before ? serviceSnapshot(before) : null;
	const next = serviceSnapshot(after);
	if (JSON.stringify(previous) !== JSON.stringify(next) || before?.imageUrl !== after.imageUrl) await appendRecordHistory(ctx, { entityType: 'service', entityId: after._id, actor, kind, before: previous, after: { ...next, photoChanged: before?.imageUrl !== after.imageUrl } });
}

/** Appointments that still occupy staff, including completed service turnaround. */
export async function countUpcoming(ctx: QueryCtx | MutationCtx, owner: { staffId: Id<'staff'> } | { serviceId: Id<'services'> }) {
	const now = Date.now();
	const rows = 'staffId' in owner
		? ctx.db.query('appointments').withIndex('by_staff_start', (q) => q.eq('staffId', owner.staffId).gte('start', now - APPOINTMENT_LOOKBACK))
		: ctx.db.query('appointments').withIndex('by_service_start', (q) => q.eq('serviceId', owner.serviceId).gte('start', now - APPOINTMENT_LOOKBACK));
	let count = 0;
	for await (const appointment of boundedIntegrityRows(rows)) {
		if (appointment.blockedUntil > now && blocksTime(appointment)) count++;
	}
	return count;
}

/** Archived staff keep their past appointments but leave every service. */
export async function archiveStaffRecord(ctx: MutationCtx, staff: Doc<'staff'>, actor: string) {
	await initializeWeeklyPattern(ctx, staff._id, actor);
	const upcoming = await countUpcoming(ctx, { staffId: staff._id });
	if (upcoming) refuse('refused', `Reassign or cancel ${staff.name}'s ${appointmentCount(upcoming)} first`);
	let servicesUpdated = 0;
	const archivedServiceIds: Id<'services'>[] = [];
	const services = await ctx.db.query('services').take(201);
	if (services.length > 200) refuse('refused', 'Too many services to archive assignments safely. Contact support.');
	for (const service of services) {
		if (!service.staffIds.includes(staff._id)) continue;
		const changes = { staffIds: service.staffIds.filter((id) => id !== staff._id), revision: (service.revision ?? 0) + 1, updatedAt: Date.now() };
		await ctx.db.patch(service._id, changes);
		archivedServiceIds.push(service._id);
		await logService(ctx, service, { ...service, ...changes }, actor, 'staff_archived');
		servicesUpdated++;
	}
	await ctx.db.patch(staff._id, { status: 'archived', archivedAt: staff.status === 'archived' ? staff.archivedAt ?? staff.updatedAt : Date.now(), archivedServiceIds: [...new Set([...(staff.archivedServiceIds ?? []), ...archivedServiceIds])], updatedAt: Date.now() });
	return { servicesUpdated };
}

/** Booked appointments that would fall inside the time off. */
export async function timeOffConflicts(ctx: Pick<QueryCtx, 'db'>, staffId: Id<'staff'>, start: number, end: number) {
	const conflicts: Array<{ appointmentId: Id<'appointments'>; start: number }> = [];
	const from = Math.max(start, Date.now());
	// An appointment still in progress can overlap leave that already ended.
	const earliestStart = from - APPOINTMENT_LOOKBACK;
	if (end <= earliestStart) return conflicts;
	for await (const appointment of boundedIntegrityRows(ctx.db.query('appointments').withIndex('by_staff_start', (q) =>
		q.eq('staffId', staffId).gte('start', earliestStart).lt('start', end)
	))) {
		if (appointment.blockedUntil > from && blocksTime(appointment)) conflicts.push({ appointmentId: appointment._id, start: appointment.start });
	}
	return conflicts;
}

/** Saves one person's time off with its history. The caller has checked the range, label and appointment conflicts. */
export async function createTimeOff(ctx: MutationCtx, adminEmail: string, person: Doc<'staff'>, { start, end, label }: { start: number; end: number; label: string }) {
	const timeOffId = await ctx.db.insert('staffTimeOff', { staffId: person._id, start, end, label, createdByAdminEmail: adminEmail });
	await appendRecordHistory(ctx, { entityType: 'timeOff', entityId: timeOffId, actor: adminEmail, kind: 'created', effectiveAt: start, after: { staffId: person._id, staffName: person.name, start, end, label } });
	return timeOffId;
}

export async function deleteTimeOff(ctx: MutationCtx, adminEmail: string, row: Doc<'staffTimeOff'>) {
	await ctx.db.delete(row._id);
	await appendRecordHistory(ctx, { entityType: 'timeOff', entityId: row._id, actor: adminEmail, kind: 'removed', effectiveAt: row.start, before: timeOffSnapshot(row) });
}

export async function assertTimeOffFits(ctx: MutationCtx, staffId: Id<'staff'>, start: number, end: number) {
	assertTimeOffRange(start, end);
	if ((await timeOffConflicts(ctx, staffId, start, end)).length) refuse('refused', 'Reassign or cancel the appointments during this time off first');
}

// The browser sends optimized bytes to an action that creates a new file and registers it as pending.
// Public callers cannot register an existing storage ID, so property files cannot become deletable avatars.

export async function attachAvatarUpload(ctx: MutationCtx, storageId: Id<'_storage'>) {
	return { avatarUrl: await attachPhotoUpload(ctx, storageId), avatarStorageId: storageId };
}

export async function attachServiceImage(ctx: MutationCtx, storageId: Id<'_storage'>) {
	return { imageUrl: await attachPhotoUpload(ctx, storageId), imageStorageId: storageId };
}

export const SELECTED_STAFF_READ_LIMIT = 10;

export type ScheduleBlock = { staffId: Id<'staff'>; start: number; end: number; label: string } & (
	| { kind: 'break'; date: string; original: RosterBreak; plan: DayPlan; override: boolean }
	| { kind: 'time_off'; timeOff: Doc<'staffTimeOff'> }
);

export async function loadAppointment(ctx: QueryCtx | MutationCtx, appointmentId: Id<'appointments'>) {
	const appointment = await ctx.db.get(appointmentId);
	if (!appointment) refuse('not_found', 'Appointment not found');
	return appointment;
}

export async function boundedStaff(ctx: QueryCtx | MutationCtx) {
	const rows = await ctx.db.query('staff').take(201);
	if (rows.length > 200) refuse('refused', 'Too many staff to show safely. Contact support.');
	return rows;
}

/** Admin-only slot list: past slots are evidence entry, future slots still require availability. */
export async function adminStarts(ctx: QueryCtx | MutationCtx, people: Doc<'staff'>[], date: string, ask: SlotAsk & { nonBlocking?: boolean }) {
	const { occupyMs, nonBlocking = false, since = Date.now() } = ask;
	const [from, to] = localDayRange(date);
	const future = nonBlocking ? [] : await openStarts(ctx, people.filter(p => p.status === 'active'), date, { ...ask, since });
	const slots = [...future];
	for (let start = from; start < to; start += 15 * MINUTE) {
		if (start + occupyMs <= Date.now() || (nonBlocking && start >= since)) slots.push({ start, staffIds: people.map(p => p._id) });
	}
	return slots.sort((a, b) => a.start - b.start);
}

export function assertPageSize(size: number) {
	if (!Number.isInteger(size) || size < 1 || size > 100) refuse('refused', 'Page size must be 1–100');
}

export const transitions: Record<Doc<'appointments'>['status'], Doc<'appointments'>['status'][]> = {
	booked: ['arrived', 'in_service', 'completed', 'no_show'],
	arrived: ['in_service', 'completed', 'no_show'],
	in_service: ['completed'],
	completed: [], cancelled: [], no_show: []
};

export type ServiceTerms = Pick<Doc<'services'>, 'durationMin' | 'bufferMin' | 'price' | 'currency'> & { rangedPrice?: RangedPrice };

/**
 * What a booking is (its service, length or add-ons) changes only while booked or arrived, unpaid, with no
 * deposit or checkout (appointmentTermsLock, which the sheet shares), and while no open POS order charges it.
 */
async function assertTermsEditable(ctx: MutationCtx, appointment: Doc<'appointments'>, what: string) {
	const lock = appointmentTermsLock(appointment, Date.now());
	if (lock === 'status') refuse('refused', `Only booked or arrived appointments can change ${what}`);
	if (lock === 'paid' || lock === 'refunded') throw new ConvexError(`Paid appointments cannot change ${what}`);
	if (lock) throw new ConvexError(`An appointment with a deposit or active checkout cannot change ${what}`);
	await assertNotOnOpenOrder(ctx, { appointmentId: appointment._id }, 'This appointment');
}

/** Booked add-ons that go with `service` as well, kept at their price as sold; archived ones don't move to another service. */
async function addOnsKeptFor(ctx: MutationCtx, appointment: Doc<'appointments'>, service: Doc<'services'>) {
	const booked = appointment.addOns ?? [];
	if (appointment.serviceId === service._id) return booked;
	const kept: AppointmentAddOn[] = [];
	for (const addOn of booked) {
		const row = await ctx.db.get(addOn.addOnId);
		if (row && row.currency === service.currency && addOnLink(row, service)) kept.push(addOn);
	}
	return kept;
}

/**
 * Same staff and start time; the length, turnaround and price follow the reviewed service. Add-ons
 * (`addOnIds`, else the ones booked) must go with the new service: booked ones that still go with it keep
 * their price as sold. `expectedAddOns` refuses when their minutes or money changed since staff reviewed them.
 */
export async function serviceChange(ctx: MutationCtx, appointment: Doc<'appointments'>, serviceId: Id<'services'>, input: {
	expected?: ServiceTerms; durationMin?: number; addOnIds?: Id<'serviceAddOns'>[]; expectedAddOns?: ExpectedAddOns;
} = {}) {
	const { expected, durationMin } = input;
	await assertTermsEditable(ctx, appointment, 'service');
	const service = await ctx.db.get(serviceId);
	if (!service || service.status !== 'active') refuse('refused', 'Service unavailable');
	const option = resolveServiceOption(service, durationMin);
	if (appointment.status === 'arrived' && option.rangedPrice && !appointment.coverage) {
		throw new ConvexError('Return the appointment to booked before changing to a service that requires a deposit.');
	}
	if (expected && (option.durationMin !== expected.durationMin || service.bufferMin !== expected.bufferMin || option.price !== expected.price || service.currency !== expected.currency || !sameRangedPrice(option.rangedPrice, expected.rangedPrice))) {
		refuse('refused', 'The service changed since you reviewed it. Review the latest service and try again.');
	}
	const staff = await ctx.db.get(appointment.staffId);
	if (!staff || staff.status !== 'active' || !service.staffIds.includes(staff._id)) {
		refuse('refused', `${staff?.name ?? 'This staff member'} doesn't perform ${service.name}`);
	}
	const addOns = await requireAppointmentAddOns(input.expectedAddOns, ctx, service, input.addOnIds ?? (appointment.addOns ?? []).map(addOn => addOn.addOnId),
		{ serviceMin: option.durationMin, turnaroundMin: service.bufferMin }, await addOnsKeptFor(ctx, appointment, service));
	// Checkout can't charge a range with add-ons: drop them first.
	if (option.rangedPrice && addOns.length) refuse('refused', `${service.name} can’t take add-ons: it has a price range.`);
	const bookedMin = option.durationMin + appointmentAddOnsMinutes({ addOns });
	const { end, blockedUntil } = bookingWindow(appointment.start, bookedMin, service.bufferMin);
	if ((await staffBusyRanges(ctx, staff, appointment.start, blockedUntil, appointment._id)).length) {
		refuse('refused', `${staff.name} isn't free for the full ${blockMinutes(bookedMin, service.bufferMin)} minutes this service needs`);
	}
	await assertBedsFreeFor(ctx, appointment, { start: appointment.start, blockedUntil, serviceId: service._id });
	const rangeOffer = option.rangedPrice
		? buildServiceRangeOffer({
			serviceId: service._id,
			serviceSlug: service.slug,
			serviceName: service.name,
			durationMin: option.durationMin,
			start: appointment.start,
			currency: service.currency,
			rangedPrice: option.rangedPrice,
		})
		: undefined;
	return {
		serviceId: service._id,
		serviceNameSnapshot: service.name,
		end,
		blockedUntil,
		serviceDurationMin: option.durationMin,
		addOns: addOns.length ? addOns : undefined,
		price: option.price,
		currency: service.currency,
		rangeOffer,
		holdExpiresAt: rangeOffer ? Date.now() + APPOINTMENT_HOLD_MS : undefined,
	};
}

/**
 * Same service, length, staff, start and turnaround, with these add-ons instead. Booked add-ons that stay
 * keep their price as sold (even archived); new ones must be active and go with the service. When the
 * booking grows, the therapist must be free for the extra minutes. `expectedAddOns` as in serviceChange.
 */
export async function addOnsChange(ctx: MutationCtx, appointment: Doc<'appointments'>, addOnIds: Id<'serviceAddOns'>[], expectedAddOns?: ExpectedAddOns) {
	await assertTermsEditable(ctx, appointment, 'add-ons');
	const service = await ctx.db.get(appointment.serviceId);
	if (!service) refuse('refused', 'Service unavailable');
	if (addOnIds.length && appointment.rangeOffer) refuse('refused', 'This appointment has a price range, so it can’t take add-ons.');
	const serviceMin = serviceMinutes(appointment);
	const turnaroundMin = turnaroundMinutes(appointment);
	const addOns = await requireAppointmentAddOns(expectedAddOns, ctx, service, addOnIds, { serviceMin, turnaroundMin }, appointment.addOns);
	const window = bookingWindow(appointment.start, serviceMin + appointmentAddOnsMinutes({ addOns }), turnaroundMin);
	if (window.blockedUntil > appointment.blockedUntil) {
		const staff = await ctx.db.get(appointment.staffId);
		if (!staff || staff.status !== 'active' || (await staffBusyRanges(ctx, staff, appointment.blockedUntil, window.blockedUntil, appointment._id)).length) {
			refuse('refused', notFreeForExtra(staff?.name ?? 'This staff member', (window.blockedUntil - appointment.blockedUntil) / MINUTE));
		}
		await assertBedsFreeFor(ctx, appointment, window);
	}
	return { addOns: addOns.length ? addOns : undefined, end: window.end, blockedUntil: window.blockedUntil, serviceDurationMin: serviceMin };
}

export type RosterConflict = {
	staffId: Id<'staff'>;
	staffName: string;
	date: string;
	appointmentId: Id<'appointments'>;
	start: number;
	end: number;
	guestName: string;
	confirmationCode: string;
	serviceName: string;
};

export const STALE_ROSTER = 'This roster day changed since you opened it. Review the latest schedule and try again.';

export const NOT_SCHEDULED = 'The staff schedule for this date is not set yet, so it is not fully booked. Say it is not scheduled yet and offer another date or to have the team follow up.';

export const STAFF_AVATAR_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
