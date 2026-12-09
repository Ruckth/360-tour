import type { UserIdentity } from 'convex/server';
import { v } from 'convex/values';
import { accessForIdentity, adminMutation, adminQuery, authenticatedQuery, findStaffGrantByEmail, requireOwner, validStaffEmail } from '../auth/model';
import { resolveAppointmentIntake } from '../settings/model';
import type { QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { intakeAnswersValidator, validateIntakeAnswers } from '../shared/intakeRules';
import { appointmentIntake, missingBeforeServiceAnswers, canEditBeforeServiceAnswers } from './private/intake';
import { refuse } from '../shared/refuse';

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
		if (!row || !appointment || !canEditBeforeServiceAnswers(appointment.status)) refuse('refused', 'This appointment is unavailable for intake updates.');
		if (row.revision !== expectedRevision) refuse('refused', 'The service answers changed. Review the current answers before saving.');
		const normalized = validateIntakeAnswers(row.snapshot.fields, 'beforeService', 'desk', answers);
		await ctx.db.patch(row._id, { beforeServiceAnswers: normalized, revision: row.revision + 1 });
		return null;
	}
});

export const setFulfillmentAccount = adminMutation({
	args: { staffId: v.id('staff'), email: v.union(v.string(), v.null()) },
	handler: async (ctx, { staffId, email }) => {
		await requireOwner(ctx);
		if (!await ctx.db.get(staffId)) refuse('not_found', 'Staff member not found.');
		const existing = await ctx.db.query('serviceStaffIdentities').withIndex('by_staffId', q => q.eq('staffId', staffId)).unique();
		if (email === null) {
			if (existing) await ctx.db.delete(existing._id);
			return null;
		}
		const grant = await findStaffGrantByEmail(ctx, validStaffEmail(email));
		if (!grant?.tokenIdentifier) refuse('refused', 'The staff account must accept its team invitation first.');
		const tokenIdentifier = grant.tokenIdentifier;
		const linked = await ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique();
		if (linked && linked.staffId !== staffId) refuse('refused', 'This account is already linked to another staff member.');
		if (existing) await ctx.db.patch(existing._id, { tokenIdentifier });
		else await ctx.db.insert('serviceStaffIdentities', { staffId, tokenIdentifier });
		return null;
	}
});

const assignedStatuses = ['booked', 'arrived', 'in_service'] as const;
function canFulfill(status: Doc<'appointments'>['status']) {
	return canEditBeforeServiceAnswers(status) || status === 'in_service';
}

async function assignedStaff(ctx: QueryCtx, identity: UserIdentity) {
	const access = await accessForIdentity(ctx, identity);
	if (!access.role) return null;
	const link = await ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique();
	if (!link) return null;
	const staff = await ctx.db.get(link.staffId);
	return staff?.status === 'active' ? staff : null;
}

export const listAssignedFulfillment = authenticatedQuery({
	args: {},
	handler: async ctx => {
		const staff = await assignedStaff(ctx, ctx.identity);
		if (!staff) return null;
		const today = Date.now() - 86_400_000;
		const rows = await Promise.all(assignedStatuses.map(status => ctx.db.query('appointments')
			.withIndex('by_staffId_and_status_and_start', q => {
				const statusRange = q.eq('staffId', staff._id).eq('status', status);
				return status === 'booked' ? statusRange.gte('start', today) : statusRange;
			}).take(30)));
		return rows.flat().sort((a, b) => a.start - b.start).map(appointment => ({
			id: appointment._id, service: appointment.serviceNameSnapshot ?? 'Service', start: appointment.start, status: appointment.status,
		}));
	}
});

export const assignedFulfillment = authenticatedQuery({
	args: { appointmentId: v.string() },
	handler: async (ctx, { appointmentId }) => {
		const staff = await assignedStaff(ctx, ctx.identity);
		const id = ctx.db.normalizeId('appointments', appointmentId);
		if (!staff || !id) return null;
		const appointment = await ctx.db.get(id);
		if (appointment?.staffId !== staff._id || !canFulfill(appointment.status)) return null;
		const row = await appointmentIntake(ctx, id);
		const booking = row?.bookingAnswers ?? {};
		const later = row?.beforeServiceAnswers ?? {};
		const fields = row?.snapshot.fields ?? [];
		const shared = fields.filter(field => field.visibility === 'standard' && field.fulfillmentAudience === 'assigned');
		const answers = shared.flatMap(field => {
			const value = field.stage === 'booking' ? booking[field.key] : later[field.key];
			return value === undefined ? [] : [{ key: field.key, label: field.label, value }];
		});
		const pending = missingBeforeServiceAnswers(fields, later)
			.filter(field => field.visibility === 'standard' && field.fulfillmentAudience === 'assigned').map(field => field.label);
		return { service: appointment.serviceNameSnapshot ?? (await ctx.db.get(appointment.serviceId))?.name, start: appointment.start, answers, pending };
	}
});
