import { ConvexError, type Infer } from 'convex/values';
import { appointmentHoldExpiresAt, needsServiceDeposit } from '../../shared/serviceRange';
import type { PaginationOptions } from 'convex/server';
import { streams } from '../../lib/streams';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { flags } from '../../lib/env';
import { scheduleCommission, sourceRule } from './pay/ledger';
import { syncServiceUse } from './serviceSupplies';
import { deliveryCostVersion } from './costSchedule';
import { appointmentRevision } from '../../shared/appointmentWindow';
import { appointmentLookupFields } from './serviceSlots';
import { assertBeforeServiceComplete } from './intake';
import { assertVisitReturnAvailable } from './visitReturnGuard';
import { dropSourceRow, markCustomerValueStale, schedulePointsSource } from '../../pos/model';
import { refuse } from '../../shared/refuse';
import type { appointmentAudit } from '../../shared/appointmentAudit';
import { appendRecordHistory } from '../../audit/model';
import { notifyAppointment, notifyStaff } from '../../notifications/model';
import { concernsGuest } from '../../shared/notifications/appointment';

/**
 * Shared recording for calendar edits and guest cancellations. Each tracked change
 * bumps the revision and keeps its old and new values in history.
 */

type Appointment = Doc<'appointments'>;

type ChangeKind = Infer<typeof appointmentAudit>['kind'];

export const STALE_APPOINTMENT = 'This appointment changed since you opened it. Review the latest details and try again.';

export const HISTORY_LIMIT = 50;

const REASON_MAX = 500;

/** Fields whose old and new values are kept in the history. */
const TRACKED = [
	'attendeeId', 'reportCustomerId', 'staffId', 'serviceId', 'start', 'end', 'blockedUntil', 'price', 'currency',
	'amountPaid', 'amountRefunded', 'financialRevision', 'status', 'paymentStatus', 'guestName', 'guestPhone', 'guestEmail', 'guestLocale', 'notes', 'payPlan',
	'staffNameSnapshot', 'serviceNameSnapshot', 'paidAt', 'paidBy', 'depositPaidAt', 'receiptNumber', 'refundedAt', 'cancelledAt', 'cancelledBy', 'cancellationReason'
] as const;

type Tracked = (typeof TRACKED)[number];

export type AppointmentPatch = Partial<Pick<Appointment,
	Tracked
	| 'serviceDurationMin' | 'addOns' | 'addOnsPaid' | 'addOnsBilled' | 'addOnsRefunded' | 'addOnsVat' | 'receiptVatShare' | 'actualCosts' | 'coverage' | 'pendingReturn' | 'restoredCoverageAt' | 'intakeRevision'
	| 'undone' | 'askedStaffId' | 'rangeOffer' | 'rangeReview' | 'rangeFinal' | 'holdExpiresAt' | 'whatsappUpdates' | 'whatsappRefused'
	| 'checkoutAttempt' | 'checkoutRequest' | 'stripeCheckoutSessionId' | 'stripeCheckoutUrl' | 'stripeCheckoutExpiresAt' | 'stripeCheckoutAmount' | 'stripePaymentIntentId'
>>;

/** Fields customer value reads (pos/private/customerValue.ts): only a change to one queues a recompute. */
const VALUE_FIELDS = [
	'attendeeId', 'reportCustomerId', 'serviceId', 'end', 'price', 'currency', 'amountPaid', 'amountRefunded', 'financialRevision', 'status', 'paymentStatus',
	'receiptVatShare', 'addOnsBilled', 'addOnsRefunded', 'addOnsVat', 'actualCosts', 'coverage', 'restoredCoverageAt',
] as const satisfies readonly (keyof AppointmentPatch)[];

const POINTS_FIELDS = ['attendeeId', 'end', 'currency', 'amountPaid', 'amountRefunded', 'addOnsBilled', 'addOnsRefunded', 'status', 'paymentStatus'] as const satisfies readonly (keyof AppointmentPatch)[];

export type ChangeEntry = { actor: string; kind: ChangeKind; reason?: string; effectiveAt?: number; warnings?: string[]; details?: Array<{ field: string; from: string | number | null; to: string | number | null }>;
	/** false: staff chose not to tell the guest that it is cancelled. */
	tellGuest?: boolean;
	/** With `tellGuest: false`, a cancellation taken back: the guest knew of the booking before it. */
	guestKnew?: boolean };

/** Refuses a change confirmed against an older version of the appointment. */
export function assertFresh(appointment: Appointment, expectedRevision: number): void {
	if (appointmentRevision(appointment) !== expectedRevision) refuse('refused', STALE_APPOINTMENT);
}

export function assertAppointmentStatusPayment(appointment: Appointment, status: Appointment['status']): void {
	if (status === 'arrived' || status === 'in_service' || status === 'completed') {
		if (needsServiceDeposit(appointment)) {
			throw new ConvexError('Record the required deposit or apply package coverage before proceeding.');
		}
		if (status === 'completed' && appointment.rangeOffer && !appointment.rangeFinal && !appointment.coverage) {
			throw new ConvexError('Set the final price within the agreed range before completing this appointment.');
		}
	}
	if (status === 'booked' && needsServiceDeposit(appointment) && Date.now() >= appointmentHoldExpiresAt(appointment)) {
		throw new ConvexError('This appointment hold expired. Please book a new time.');
	}
}

export function cleanReason(reason: string | undefined): string | undefined {
	const trimmed = reason?.trim();
	if (trimmed && trimmed.length > REASON_MAX) refuse('refused', `Reason must be at most ${REASON_MAX} characters`);
	return trimmed || undefined;
}

/** Applies the patch and records it. Returns false (and writes nothing) when no tracked field changes. */
export async function recordAppointmentChange(ctx: MutationCtx, appointment: Appointment, patch: AppointmentPatch, entry: ChangeEntry, returnId?: Id<'orderReturns'>): Promise<boolean> {
	assertVisitReturnAvailable(appointment, returnId);
	const changes = [...TRACKED
		.filter((field) => field in patch && (patch[field] ?? null) !== (appointment[field] ?? null))
		.map((field) => ({ field, from: appointment[field] ?? null, to: patch[field] ?? null })), ...(entry.details ?? [])];
	const untrackedKeys = Object.keys(patch).filter((field) => !(TRACKED as readonly string[]).includes(field));
	if (!changes.length && !untrackedKeys.length) return false;
	// Asked at the start, and closed from then on: a running treatment whose guest changed can still be finished.
	if (patch.status !== appointment.status && appointment.status !== 'in_service' && (patch.status === 'in_service' || patch.status === 'completed')) {
		await assertBeforeServiceComplete(ctx, appointment);
	}
	const effectiveAt = entry.effectiveAt ?? Date.now();
	if (!Number.isSafeInteger(effectiveAt)) refuse('refused', 'Invalid effective time');
	// Keeps the exact-lookup fields in step with the guest's phone and email (and fills them on a
	// row saved before they existed). A removed email clears its lookup form.
	const lookup = appointmentLookupFields({
		guestPhone: 'guestPhone' in patch ? patch.guestPhone ?? '' : appointment.guestPhone,
		guestEmail: 'guestEmail' in patch ? patch.guestEmail : appointment.guestEmail
	});
	// Bind a delivered visit to the immutable finance entry that was available at completion.
	const deliveryChanged = (patch.status !== undefined && patch.status !== appointment.status)
		|| (patch.serviceId !== undefined && patch.serviceId !== appointment.serviceId)
		|| (patch.end !== undefined && patch.end !== appointment.end);
	const schedule = deliveryChanged
		? {costScheduleId: undefined, ...((patch.status ?? appointment.status) === 'completed'
			? await deliveryCostVersion(ctx, patch.serviceId ?? appointment.serviceId, patch.end ?? appointment.end) : {})}
		: {};
	// `statusStep` undoes the last tap only while nothing came after it: kept longer, every visit would carry it for good.
	await ctx.db.patch(appointment._id, { ...patch, ...lookup, ...schedule, ...(appointment.undone && patch.status !== undefined && patch.status !== 'cancelled' && { undone: undefined }), ...(appointment.statusStep && { statusStep: undefined }), ...(patch.paymentStatus === 'unpaid' && {receiptVatShare: undefined, addOnsPaid: undefined, addOnsBilled: undefined, addOnsRefunded: undefined, addOnsVat: undefined}), revision: appointmentRevision(appointment) + 1 });
	if (patch.status !== appointment.status && (patch.status === 'cancelled' || patch.status === 'no_show')) {
		await dropSourceRow(ctx, { appointmentId: appointment._id }, entry.actor, patch.status === 'no_show' ? 'marked no-show' : 'cancelled');
	}
	const wasCompleted = appointment.status === 'completed';
	const completed = (patch.status ?? appointment.status) === 'completed';
	const serviceId = patch.serviceId ?? appointment.serviceId;
	if (completed !== wasCompleted || (completed && serviceId !== appointment.serviceId)) {
		await syncServiceUse(ctx, {
			appointmentId: appointment._id, confirmationCode: appointment.confirmationCode, actor: entry.actor,
			revision: appointmentRevision(appointment) + 1, serviceId: completed ? serviceId : undefined,
		});
	}
	// Completion, payments, refunds and costs feed the visit customer's value (attendee, else the report customer); notes don't.
	if (VALUE_FIELDS.some(field => field in patch && JSON.stringify(patch[field] ?? null) !== JSON.stringify(appointment[field] ?? null))) {
		const nextAttendee = 'attendeeId' in patch ? patch.attendeeId : appointment.attendeeId;
		const nextReportCustomer = 'reportCustomerId' in patch ? patch.reportCustomerId : appointment.reportCustomerId;
		await markCustomerValueStale(ctx, [appointment.attendeeId ?? appointment.reportCustomerId, nextAttendee ?? nextReportCustomer]);
	}
	if ((appointment.attendeeId || patch.attendeeId) && POINTS_FIELDS.some(field => field in patch && (patch[field] ?? null) !== (appointment[field] ?? null))) {
		await schedulePointsSource(ctx, `service:${appointment._id}`);
	}
	if (flags.staffPay()) {
		const fields = (['staffId', 'paymentStatus', 'amountPaid', 'amountRefunded', 'receiptVatShare', 'addOnsBilled', 'addOnsRefunded', 'addOnsVat', 'price', 'status', 'coverage', 'rangeFinal'] as const)
			.filter(field => field in patch && JSON.stringify(patch[field]) !== JSON.stringify(appointment[field]));
		if (fields.length) {
			const sourceKey = `appointment:${appointment._id}`;
			const now = Date.now();
			if (fields.includes('staffId')) {
				const rule = await sourceRule(ctx, sourceKey);
				if (rule?.shares?.length) {
					const reason = entry.reason ?? 'Therapist changed';
					const change = { shares: undefined, revision: rule.revision + 1, reason, updatedAt: now, updatedBy: entry.actor };
					await ctx.db.patch(rule._id, change);
					await appendRecordHistory(ctx, {
						entityType: 'commissionSource', entityId: sourceKey, actor: entry.actor, reason,
						kind: 'split', before: rule, after: { ...rule, ...change },
					});
				}
			}
			const coverageRemoved = Boolean(appointment.coverage && 'coverage' in patch && !patch.coverage);
			const reason = fields.includes('staffId')
				? 'staff_change'
				: (patch.amountRefunded ?? 0) > appointment.amountRefunded || (patch.addOnsRefunded ?? 0) > (appointment.addOnsRefunded ?? 0) || coverageRemoved
					? 'refund'
					: patch.paymentStatus === 'unpaid' && appointment.paymentStatus !== 'unpaid'
						? 'void'
						: fields.length === 1 && fields[0] === 'status'
							? 'status'
							: 'paid';
			await scheduleCommission(ctx, sourceKey, reason === 'staff_change' ? now : effectiveAt, reason, entry.actor);
		}
	}
	const audit = {
		appointmentId: appointment._id, at: Date.now(), actor: entry.actor, kind: entry.kind,
		currencyBefore: appointment.currency, currencyAfter: patch.currency ?? appointment.currency,
		...(entry.reason ? { reason: entry.reason } : {}), changes: [...changes,
			...(entry.effectiveAt !== undefined ? [{ field: 'effectiveAt', from: null, to: effectiveAt }] : []),
			...(entry.warnings ?? []).map(warning => ({ field: 'warning', from: null, to: warning }))]
	};
	await appendRecordHistory(ctx, { appointmentAudit: audit, entityType: 'appointment', entityId: appointment._id, actor: entry.actor, kind: entry.kind, effectiveAt,
		...(entry.reason ? { reason: entry.reason } : {}),
		before: Object.fromEntries(changes.map(change => [change.field, change.from])),
		after: { ...Object.fromEntries(changes.map(change => [change.field, change.to])), ...(entry.warnings?.length ? { warnings: entry.warnings } : {}) }
	});
	if (concernsGuest(appointment, { ...appointment, ...patch })) await notifyAppointment(ctx, appointment._id, appointment, { quiet: entry.tellGuest === false, knew: entry.guestKnew });
	await notifyStaff(ctx, { type: 'appointment', appointmentId: appointment._id, before: appointment });
	return true;
}

/** Cancels while keeping the record and its payment state; the time is freed because cancelled appointments don't block. `undone`: a booking taken back right after it was made. */
export async function cancelAppointmentRecord(ctx: MutationCtx, appointment: Appointment, input: { actor: string; reason?: string; tellGuest?: boolean; undone?: true }) {
	const reason = cleanReason(input.reason);
	await recordAppointmentChange(ctx, appointment, {
		status: 'cancelled', cancelledAt: Date.now(), cancelledBy: input.actor, cancellationReason: reason, undone: input.undone
	}, { actor: input.actor, kind: 'cancelled', reason, tellGuest: input.tellGuest });
}

/** Notes on the original that it was booked again; the original record itself is left as it was. */
export async function recordRebooked(ctx: MutationCtx, original: Appointment, confirmationCode: string, actor: string) {
	const audit = {
		appointmentId: original._id, at: Date.now(), actor, kind: 'rebooked' as const,
		currencyBefore: original.currency, currencyAfter: original.currency,
		changes: [{ field: 'rebookedAs', from: null, to: confirmationCode }]
	};
	await appendRecordHistory(ctx, { appointmentAudit: audit, entityType: 'appointment', entityId: original._id, actor, kind: 'rebooked', after: { rebookedAs: confirmationCode } });
}

export type AppointmentHistoryEntry = Infer<typeof appointmentAudit> & { _id: Id<'recordChanges'>; _creationTime: number };

function historyStream(ctx: QueryCtx | MutationCtx, appointmentId: Id<'appointments'>) {
  return streams(ctx.db).query('recordChanges')
    .withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', appointmentId)).order('desc')
    .map(async (row): Promise<AppointmentHistoryEntry | null> => row.appointmentAudit ? { ...row.appointmentAudit, _id: row._id, _creationTime: row._creationTime } : null);
}

export async function appointmentHistory(ctx: QueryCtx | MutationCtx, appointmentId: Id<'appointments'>) {
  return await historyStream(ctx, appointmentId).take(HISTORY_LIMIT);
}

export async function appointmentHistoryPage(ctx: QueryCtx | MutationCtx, appointmentId: Id<'appointments'>, options: PaginationOptions) {
  return await historyStream(ctx, appointmentId).paginate(options);
}
