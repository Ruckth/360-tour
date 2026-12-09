import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx, MutationCtx } from '../../_generated/server';
import { applicableIntakeFields, validateIntakeAnswers, type IntakeAnswers, type IntakeField } from '../../shared/intakeRules';
import { refuse } from '../../shared/refuse';

export function validateAppointmentIntake(fields: IntakeField[], audience: 'chat' | 'desk', answers: IntakeAnswers) {
	const normalized = validateIntakeAnswers(fields, 'booking', audience, answers);
	if (audience === 'chat') {
		const needsPrivateDesk = applicableIntakeFields(fields, 'booking', 'desk', normalized)
			.some(field => field.required && normalized[field.key] === undefined);
		if (needsPrivateDesk) refuse('refused', 'This service requires a private booking step. Offer to connect the guest with the desk to complete their booking.');
	}
	return normalized;
}

export async function appointmentIntake(ctx: QueryCtx | MutationCtx, appointmentId: Id<'appointments'>) {
	return ctx.db.query('appointmentIntakeAnswers').withIndex('by_appointmentId', q => q.eq('appointmentId', appointmentId)).unique();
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
	const row = await appointmentIntake(ctx, appointment._id);
	const missing = row ? missingBeforeServiceAnswers(row.snapshot.fields, row.beforeServiceAnswers ?? {}) : [];
	if (missing.length) refuse('refused', `Complete before-service details first: ${missing.map(field => field.label).join(', ')}.`);
}
