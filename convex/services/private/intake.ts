import type { Id } from '../../_generated/dataModel';
import type { QueryCtx, MutationCtx } from '../../_generated/server';
import { applicableIntakeFields, validateIntakeAnswers, type IntakeAnswers, type IntakeField } from '../../shared/intakeRules';

export function validateAppointmentIntake(fields: IntakeField[], audience: 'chat' | 'desk', answers: IntakeAnswers) {
	const normalized = validateIntakeAnswers(fields, 'booking', audience, answers);
	if (audience === 'chat') {
		const needsPrivateDesk = applicableIntakeFields(fields, 'booking', 'desk', normalized)
			.some(field => field.required && normalized[field.key] === undefined);
		if (needsPrivateDesk) throw new Error('This service requires a private booking step. Offer to connect the guest with the desk to complete their booking.');
	}
	return normalized;
}

export async function appointmentIntake(ctx: QueryCtx | MutationCtx, appointmentId: Id<'appointments'>) {
	return ctx.db.query('appointmentIntakeAnswers').withIndex('by_appointmentId', q => q.eq('appointmentId', appointmentId)).unique();
}
