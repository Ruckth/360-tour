import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx, MutationCtx } from '../../_generated/server';
import { applicableIntakeFields, pressureQuestion, validateIntakeAnswers, type IntakeAnswers, type IntakeField } from '../../shared/intakeRules';
import { canCustomer, customerFeatureOn, type StaffAccess } from '../../auth/model';
import { hasOwnList } from '../../pos/model';
import type { CustomerPermission } from '../../shared/customerPermissions';
import { appointmentRevision } from '../../shared/appointmentWindow';
import { refuse } from '../../shared/refuse';
import { resortDateLabel, resortLocalParts, resortTodayIso } from '../../shared/time';

export function validateAppointmentIntake(fields: IntakeField[], audience: 'chat' | 'desk', answers: IntakeAnswers) {
	const normalized = validateIntakeAnswers(fields, 'booking', audience, answers);
	if (audience === 'chat') {
		const needsPrivateDesk = applicableIntakeFields(fields, 'booking', 'desk', normalized)
			.some(field => field.required && normalized[field.key] === undefined);
		if (needsPrivateDesk) refuse('refused', 'This service requires a private booking step. Offer to connect the guest with the desk to complete their booking.');
	}
	return normalized;
}

/**
 * What a guest answered is about them. With their own list a person reads it only of a visit they reach:
 * all of it with "care", the standard questions (such as pressure and scent) with "treat", else none.
 */
const READS_ANSWERS = ['care', 'treat'] as const satisfies readonly CustomerPermission[];
type Answering = Pick<StaffAccess, 'role' | 'customerAccess'>;
export const readsIntake = (access: Answering) => !hasOwnList(access) || READS_ANSWERS.some(key => canCustomer(access, key));
export const opensQuestion = (access: Answering) => (field: IntakeField) => !hasOwnList(access) || canCustomer(access, 'care') || canCustomer(access, 'treat') && field.visibility === 'standard';
/** Only the answers to these questions. */
export function answersTo(fields: readonly IntakeField[], answers: IntakeAnswers = {}): IntakeAnswers {
	const open = new Set(fields.map(field => field.key));
	return Object.fromEntries(Object.entries(answers).filter(([key]) => open.has(key)));
}

const intakeRow = (ctx: QueryCtx, appointmentId: Id<'appointments'>) =>
	ctx.db.query('appointmentIntakeAnswers').withIndex('by_appointmentId', q => q.eq('appointmentId', appointmentId)).unique();

/** The questions without any answer: those asked when booking are asked before the service. */
export function askedAgain<T extends Pick<Doc<'appointmentIntakeAnswers'>, 'snapshot' | 'bookingAnswers' | 'beforeServiceAnswers'>>(row: T): T {
	return {
		...row, bookingAnswers: {}, beforeServiceAnswers: undefined,
		snapshot: { ...row.snapshot, fields: row.snapshot.fields.map(field => field.stage === 'booking' ? { ...field, stage: 'beforeService' as const } : field) },
	};
}

/** Newest changes of an appointment looked at for one that took its customer off; with more, the questions are asked again. */
const CHANGES = 100;

const answered = ({ bookingAnswers, beforeServiceAnswers }: Pick<Doc<'appointmentIntakeAnswers'>, 'bookingAnswers' | 'beforeServiceAnswers'>) =>
	Object.keys({ ...bookingAnswers, ...beforeServiceAnswers }).length > 0;

/**
 * The customers who left this appointment without its answers being set aside, which only happens while the
 * visit page is off: the appointment's own change record says so, never whose the answers are. `cut`: there are
 * more changes than are looked at.
 */
async function leftUnset(ctx: QueryCtx, appointmentId: Id<'appointments'>): Promise<{ left: string[]; cut: boolean }> {
	const changes = await ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', appointmentId)).order('desc').take(CHANGES + 1);
	const leaving = changes.flatMap(({ at, appointmentAudit }) => (appointmentAudit?.changes ?? []).flatMap(({ field, from }) => field === 'attendeeId' && from !== null ? [{ at, id: String(from) }] : []));
	const last = changes[CHANGES];
	if (!leaving.length && !last) return { left: [], cut: false };
	const aside = await ctx.db.query('setAsideIntakeAnswers').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', appointmentId)).order('desc').first();
	const since = (at: number | undefined) => !aside || aside.at < (at ?? Infinity);
	return { left: leaving.filter(({ at }) => since(at)).map(({ id }) => id), cut: last !== undefined && since(last.at) };
}
async function leftUnseen(ctx: QueryCtx, appointmentId: Id<'appointments'>) {
	const { left, cut } = await leftUnset(ctx, appointmentId);
	return left.length > 0 || cut;
}
/**
 * Whether these answers may be of one of `customerIds`, who left the appointment and took nothing along. With too
 * many changes to know, they may: such answers count for nobody while the visit page is on.
 */
export async function answersLeftBy(ctx: QueryCtx, row: Doc<'appointmentIntakeAnswers'>, customerIds: ReadonlySet<string>) {
	if (!answered(row)) return false;
	const { left, cut } = await leftUnset(ctx, row.appointmentId);
	return cut || left.some(id => customerIds.has(id));
}
/** Whether there are answers and they are nobody's. */
const nobodys = async (ctx: QueryCtx, row: Doc<'appointmentIntakeAnswers'>) => answered(row) && await leftUnseen(ctx, row.appointmentId);

/**
 * The booking's questions and the answers that count now; null when it has none. The one way to read them.
 * An appointment has one row, whatever the switches. While the visit page is on its answers are of whoever
 * is on the appointment: setAnswersAside clears it when they leave, and after a change nobody set aside
 * every question is unanswered. While it is off the row counts as it is.
 */
export async function appointmentIntake(ctx: QueryCtx | MutationCtx, { _id }: Pick<Doc<'appointments'>, '_id'>): Promise<Doc<'appointmentIntakeAnswers'> | null> {
	const row = await intakeRow(ctx, _id);
	return row && customerFeatureOn('visit') && await nobodys(ctx, row) ? askedAgain(row) : row;
}

/**
 * Before the appointment's customer changes, while the visit page is on: what the one leaving answered goes to
 * a row of their own and the next is asked again, also when it is the first one coming back. Every change raises
 * the revision, so a page still showing the old answers can't save them. The first customer of an appointment
 * that had nobody keeps what was answered. A row without `answered` says only when: there was nothing, or
 * nobody can say whose it was.
 */
export async function setAnswersAside(ctx: MutationCtx, appointment: Doc<'appointments'>) {
	const row = customerFeatureOn('visit') ? await intakeRow(ctx, appointment._id) : null;
	if (!row) return;
	const revision = row.revision + 1;
	if (!appointment.attendeeId) { await ctx.db.patch(row._id, { revision }); return; }
	const { snapshot, bookingAnswers, beforeServiceAnswers } = row;
	const known = (await ctx.db.get(appointment.attendeeId))?.erasedAt === undefined
		&& answered(row) && !await nobodys(ctx, row);
	await ctx.db.insert('setAsideIntakeAnswers', {
		appointmentId: appointment._id, at: Date.now(),
		...(known ? {
			customerId: appointment.attendeeId,
			answered: { date: resortTodayIso(appointment.start), service: appointment.serviceNameSnapshot, snapshot, bookingAnswers, ...(beforeServiceAnswers ? { beforeServiceAnswers } : {}) },
		} : {}),
	});
	const { snapshot: asks } = askedAgain(row);
	await ctx.db.patch(row._id, { snapshot: asks, bookingAnswers: {}, beforeServiceAnswers: undefined, revision });
}

/** Newest bookings of one customer looked at for what they answered, for each profile, and listed. */
const PAST = 20;

/**
 * What a customer answered about their bookings, newest first: set aside when they left one, or on one they are
 * still on. Only the questions `opens` lets through; a booking with none of them isn't listed.
 * `customerIds`: customerIdSet, and the caller has checked that the customer is open to the person.
 */
export async function answeredBookings(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], { opens, on }: { opens: (field: IntakeField) => boolean; /** Only bookings of this day. */ on?: string }) {
	const [aside, visits] = await Promise.all([
		Promise.all(customerIds.map(id => ctx.db.query('setAsideIntakeAnswers').withIndex('by_customerId_and_at', q => q.eq('customerId', id)).order('desc').take(PAST))),
		Promise.all(customerIds.map(id => ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', id)).order('desc').take(PAST))),
	]);
	const own = await Promise.all(visits.flat().filter(visit => visit.intakeRevision !== undefined && (on === undefined || resortTodayIso(visit.start) === on))
		.sort((a, b) => b.start - a.start).slice(0, PAST).map(async visit => {
			const row = await appointmentIntake(ctx, visit);
			return row ? [{ id: row._id as string, date: resortTodayIso(visit.start), service: visit.serviceNameSnapshot, row }] : [];
		}));
	return [...own.flat(), ...aside.flat().flatMap(({ _id, answered }) => answered ? [{ id: _id as string, date: answered.date, service: answered.service, row: answered }] : [])]
		.filter(entry => on === undefined || entry.date === on)
		.flatMap(({ row: { snapshot, bookingAnswers, beforeServiceAnswers }, ...entry }) => {
			const given = { ...bookingAnswers, ...beforeServiceAnswers };
			const answers = snapshot.fields.filter(field => opens(field) && given[field.key] !== undefined).map(({ key, label }) => ({ key, label, value: given[key] }));
			return answers.length ? [{ ...entry, answers }] : [];
		})
		.sort((a, b) => b.date.localeCompare(a.date)).slice(0, PAST);
}

export function canEditBeforeServiceAnswers(status: Doc<'appointments'>['status']) {
	return status === 'booked' || status === 'arrived';
}

export function missingBeforeServiceAnswers(fields: IntakeField[], answers: IntakeAnswers) {
	return applicableIntakeFields(fields, 'beforeService', 'desk', answers)
		.filter(field => field.required && !Object.prototype.hasOwnProperty.call(answers, field.key));
}

export async function assertBeforeServiceComplete(ctx: MutationCtx, appointment: Doc<'appointments'>) {
	if (!appointment.intakeRevision) return;
	const row = await appointmentIntake(ctx, appointment);
	const missing = row ? missingBeforeServiceAnswers(row.snapshot.fields, row.beforeServiceAnswers ?? {}) : [];
	if (missing.length) refuse('refused', `Complete before-service details first: ${missing.map(field => field.label).join(', ')}.`);
}

/**
 * What the answers hang on that changed since the page showed the appointment at `seen`, in words for whoever is
 * about to save on it. Null: the same guest, time, service and therapist, so a payment or a note holds up nothing.
 */
async function whatChanged(ctx: QueryCtx, appointment: Doc<'appointments'>, seen: number | undefined) {
	if (seen === undefined) return 'Reload the page, then save.';
	const since = appointmentRevision(appointment) - seen;
	if (since === 0) return null;
	// Too many to know what they were.
	if (since < 0 || since > CHANGES) return 'This appointment was changed. Check, then save.';
	const records = await ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', appointment._id)).order('desc').take(CHANGES);
	// Creating and "booked again" raise no revision, so they are none of the changes since.
	const changes = records.filter(({ appointmentAudit }) => appointmentAudit && appointmentAudit.kind !== 'rebooked').slice(0, since);
	const fields = new Set(changes.flatMap(({ appointmentAudit }) => appointmentAudit?.changes.map(({ field }) => field) ?? []));
	const { date, time } = resortLocalParts(appointment.start);
	const said = [
		...(fields.has('attendeeId') ? [appointment.attendeeId ? 'is for another guest now' : 'has no customer linked now'] : []),
		...(fields.has('start') ? [`was moved to ${resortDateLabel(date, { year: false })}, ${time}`] : []),
		...(fields.has('staffId') ? [`is with ${appointment.staffNameSnapshot} now`] : []),
		...(fields.has('serviceId') ? [`is for ${appointment.serviceNameSnapshot} now`] : []),
	];
	return said.length ? `This appointment ${said.join(', and ')}. Check, then save.` : null;
}

/**
 * Staff answers to the before-service questions. The caller must have checked that the actor may save them
 * (today: an operations admin account). No actor is recorded. `seenAppointment`: from a page that shows the
 * booking (the calendar), the appointment revision it showed; while the visit page is on, a booking that has
 * another guest, time, service or therapist since is looked at first. visit.start checks it itself.
 */
export async function saveBeforeServiceAnswersRecord(ctx: MutationCtx, { appointmentId, expectedRevision, answers, seenAppointment }: {
	appointmentId: Id<'appointments'>; expectedRevision: number; answers: IntakeAnswers; seenAppointment?: { revision: number | undefined };
}): Promise<null> {
	const row = await intakeRow(ctx, appointmentId);
	const appointment = row && await ctx.db.get(appointmentId);
	if (!row || !appointment || !canEditBeforeServiceAnswers(appointment.status)) refuse('refused', 'This appointment is unavailable for intake updates.');
	const on = customerFeatureOn('visit');
	const changed = on && seenAppointment ? await whatChanged(ctx, appointment, seenAppointment.revision) : null;
	if (changed) refuse('appointment_changed', changed);
	if (row.revision !== expectedRevision) refuse('refused', 'The service answers changed. Review the current answers before saving.');
	// Whose the old answers are nobody can say, so no copy of them is kept.
	const unseen = on && await leftUnseen(ctx, appointmentId), asks = unseen ? askedAgain(row) : row;
	if (unseen) await ctx.db.insert('setAsideIntakeAnswers', { appointmentId, at: Date.now() });
	await ctx.db.patch(row._id, {
		...(unseen ? { snapshot: asks.snapshot, bookingAnswers: {} } : {}),
		beforeServiceAnswers: validateIntakeAnswers(asks.snapshot.fields, 'beforeService', 'desk', answers), revision: row.revision + 1,
	});
	return null;
}

/**
 * The pressure chosen while booking, as the answer to the service's own question before the massage. The other
 * questions stay open. The caller has checked `readsIntake`, and calls `keepBookingChoices` after it.
 */
export async function answerPressure(ctx: MutationCtx, appointmentId: Id<'appointments'>, pressure: string): Promise<{ operationKey: string }> {
	const row = await intakeRow(ctx, appointmentId), field = row && pressureQuestion(row.snapshot.fields);
	if (!row || !field) refuse('refused', 'This massage doesn’t ask for the pressure. Write it in the note.');
	await ctx.db.patch(row._id, {
		beforeServiceAnswers: { ...row.beforeServiceAnswers, ...validateIntakeAnswers([field], 'beforeService', 'desk', { [field.key]: pressure }) }, revision: row.revision + 1,
	});
	return { operationKey: `booking:${appointmentId}:${row.revision}` };
}
