import { v } from 'convex/values';
import { accessForIdentity, adminMutation, adminQuery, authenticatedQuery, findStaffGrantByEmail, requireOwner, validStaffEmail } from '../auth/model';
import { resolveAppointmentIntake } from '../settings/model';
import { applicableIntakeFields, intakeAnswersValidator, validateIntakeAnswers } from '../shared/intakeRules';
import { appointmentIntake } from './private/intake';

export const bookingFields = adminQuery({
	args: { serviceId: v.id('services') },
	handler: async (ctx, { serviceId }) => {
		const service = await ctx.db.get(serviceId);
		return service ? resolveAppointmentIntake(ctx, service) : null;
	}
});

export const appointmentDetails = adminQuery({
	args: { appointmentId: v.id('appointments') },
	handler: async (ctx, { appointmentId }) => {
		const row = await appointmentIntake(ctx, appointmentId);
		if (!row || !await ctx.db.get(appointmentId)) return null;
		const { snapshot, bookingAnswers, beforeServiceAnswers, revision } = row;
		return { snapshot, bookingAnswers, beforeServiceAnswers, revision };
	}
});

export const saveBeforeServiceAnswers = adminMutation({
	args: { appointmentId: v.id('appointments'), expectedRevision: v.number(), answers: intakeAnswersValidator },
	handler: async (ctx, { appointmentId, expectedRevision, answers }) => {
		const appointment = await ctx.db.get(appointmentId);
		const row = await appointmentIntake(ctx, appointmentId);
		if (!row || appointment?.status !== 'booked') throw new Error('This appointment is unavailable for intake updates.');
		if (row.revision !== expectedRevision) throw new Error('The service answers changed. Review the current answers before saving.');
		const normalized = validateIntakeAnswers(row.snapshot.fields, 'beforeService', 'desk', answers);
		await ctx.db.patch(row._id, { beforeServiceAnswers: normalized, revision: row.revision + 1 });
		return null;
	}
});

export const setFulfillmentAccount = adminMutation({
	args: { staffId: v.id('staff'), email: v.union(v.string(), v.null()) },
	handler: async (ctx, { staffId, email }) => {
		await requireOwner(ctx);
		if (!await ctx.db.get(staffId)) throw new Error('Staff member not found.');
		const existing = await ctx.db.query('serviceStaffIdentities').withIndex('by_staffId', q => q.eq('staffId', staffId)).unique();
		if (email === null) {
			if (existing) await ctx.db.delete(existing._id);
			return null;
		}
		const grant = await findStaffGrantByEmail(ctx, validStaffEmail(email));
		if (!grant?.tokenIdentifier) throw new Error('The staff account must accept its team invitation first.');
		const tokenIdentifier = grant.tokenIdentifier;
		const linked = await ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique();
		if (linked && linked.staffId !== staffId) throw new Error('This account is already linked to another staff member.');
		if (existing) await ctx.db.patch(existing._id, { tokenIdentifier });
		else await ctx.db.insert('serviceStaffIdentities', { staffId, tokenIdentifier });
		return null;
	}
});

export const assignedFulfillment = authenticatedQuery({
	args: { appointmentId: v.string() },
	handler: async (ctx, { appointmentId }) => {
		const access = await accessForIdentity(ctx, ctx.identity);
		if (!access.role) return null;
		const link = await ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', ctx.identity.tokenIdentifier)).unique();
		if (!link) return null;
		const id = ctx.db.normalizeId('appointments', appointmentId);
		if (!id) return null;
		const appointment = await ctx.db.get(id);
		if (appointment?.staffId !== link.staffId || appointment.status !== 'booked') return null;
		const staff = await ctx.db.get(link.staffId);
		if (staff?.status !== 'active') return null;
		const row = await appointmentIntake(ctx, id);
		const booking = row?.bookingAnswers ?? {};
		const later = row?.beforeServiceAnswers ?? {};
		const fields = row?.snapshot.fields.filter(field => field.visibility === 'standard' &&
			(field.audience.includes('chat') || field.audience.includes('guest'))) ?? [];
		const answers = fields.flatMap(field => {
			const value = field.stage === 'booking' ? booking[field.key] : later[field.key];
			return value === undefined ? [] : [{ key: field.key, label: field.label, value }];
		});
		const pending = applicableIntakeFields(fields, 'beforeService', 'desk', later)
			.filter(field => field.required && later[field.key] === undefined).map(field => field.label);
		return { service: appointment.serviceNameSnapshot ?? (await ctx.db.get(appointment.serviceId))?.name, start: appointment.start, answers, pending };
	}
});
