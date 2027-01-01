import type { UserIdentity } from 'convex/server';
import { v } from 'convex/values';
import { accessForIdentity, adminMutation, adminQuery, authenticatedQuery, canCustomer, customerFeatureOn, findStaffGrantByEmail, requireOwner, staffEmailForToken, staffQuery, validStaffEmail, worksAtResort, type StaffAccess } from '../auth/model';
import { resolveAppointmentIntake } from '../settings/model';
import type { QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { seenOnArg } from '../shared/customerToday';
import { intakeAnswersValidator } from '../shared/intakeRules';
import { answersTo, appointmentIntake, missingBeforeServiceAnswers, canEditBeforeServiceAnswers, opensQuestion, readsIntake, saveBeforeServiceAnswersRecord } from './private/intake';
import { erasingProfiles, reachReader, requireVisitReach } from '../pos/model';
import { ERASED_NAME, keepBookingChoices } from '../visits/model';
import { appointmentRevision } from '../shared/appointmentWindow';
import { refuse } from '../shared/refuse';

/** What guests answer about their health and wishes stays at the resort: a manager of another branch reads none of it. */
const readsAnswers = async (ctx: QueryCtx, access: StaffAccess) => readsIntake(access) && await worksAtResort(ctx, access);

export const bookingFields = adminQuery({
	args: { serviceId: v.id('services') },
	handler: async (ctx, { serviceId }) => {
		const service = await ctx.db.get(serviceId), intake = service && await resolveAppointmentIntake(ctx, service);
		// `answers`: may also say what the guest wants before the massage, such as the pressure.
		return intake ? { ...intake, answers: await readsAnswers(ctx, ctx.operationsAccess) } : null;
	}
});

export const appointmentDetails = adminQuery({
	args: { appointmentId: v.id('appointments'), ...seenOnArg },
	handler: async (ctx, { appointmentId }) => {
		const access = ctx.operationsAccess;
		if (!await readsAnswers(ctx, access)) return null;
		const appointment = await ctx.db.get(appointmentId), row = appointment && await appointmentIntake(ctx, appointment);
		if (!row || !appointment || !await reachReader(ctx, access).visit(appointment)) return null;
		const { snapshot, bookingAnswers, beforeServiceAnswers, revision } = row;
		// Sent back with a save while the visit page is on: the booking the page showed.
		const shown = customerFeatureOn('visit') ? { appointmentRevision: appointmentRevision(appointment) } : {};
		const fields = snapshot.fields.filter(opensQuestion(access));
		if (fields.length === snapshot.fields.length) return { ...shown, snapshot, bookingAnswers, beforeServiceAnswers, revision };
		return { ...shown, snapshot: { ...snapshot, fields }, bookingAnswers: answersTo(fields, bookingAnswers), beforeServiceAnswers: beforeServiceAnswers && answersTo(fields, beforeServiceAnswers), revision };
	}
});

export const saveBeforeServiceAnswers = adminMutation({
	args: { appointmentId: v.id('appointments'), expectedRevision: v.number(), expectedAppointmentRevision: v.optional(v.number()), answers: intakeAnswersValidator },
	handler: async (ctx, { expectedAppointmentRevision, ...args }) => {
		// The desk writes standard questions only, so whoever reads those may save them.
		if (!await readsAnswers(ctx, ctx.operationsAccess)) refuse('not_authorized', 'Not authorized');
		const appointment = await ctx.db.get(args.appointmentId);
		if (appointment) await requireVisitReach(ctx, ctx.operationsAccess, appointment);
		const before = appointment && (await appointmentIntake(ctx, appointment))?.beforeServiceAnswers;
		await saveBeforeServiceAnswersRecord(ctx, { ...args, seenAppointment: { revision: expectedAppointmentRevision } });
		if (appointment) await keepBookingChoices(ctx, appointment, { before: before ?? {}, by: ctx.admin.email, operationKey: `booking:${appointment._id}:${args.expectedRevision}` });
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

/**
 * Who signs in as which therapist, for the picker in Staff and the Archive question. `email` is null once that account
 * left the team. `marketing`: the Marketing access of the same sign-in, which may be kept under a second email.
 */
export const linkedAccounts = staffQuery({
	capability: 'manageTeam', args: {},
	handler: async (ctx) => {
		const links = await ctx.db.query('serviceStaffIdentities').take(501);
		if (links.length > 500) refuse('refused', 'Too many linked sign-ins to list here. Contact support.');
		return Promise.all(links.map(async ({ staffId, tokenIdentifier }) => {
			const [email, marketing] = await Promise.all([
				staffEmailForToken(ctx, tokenIdentifier), ctx.db.query('marketingGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).first(),
			]);
			return { staffId, email, ...(marketing ? { marketing: { id: marketing._id, revision: marketing.revision ?? 0, role: marketing.role, email: marketing.email } } : {}) };
		}));
	}
});

const assignedStatuses = ['booked', 'arrived', 'in_service'] as const;
function canFulfill(status: Doc<'appointments'>['status']) {
	return canEditBeforeServiceAnswers(status) || status === 'in_service';
}

/** Someone with their own list needs one of these for the work assigned to them: the link to a service person alone opens nothing. */
const ASSIGNED_WORK = ['care', 'treat', 'forms'] as const;

/**
 * The signed-in service person, which visits their list reaches (the visit subject rule: branch and today), and
 * which questions it opens. "No till" in Team means their own work: all of it, with the visit page on or off, and
 * the questions the shop shares with whoever does the service.
 */
async function assignedStaff(ctx: QueryCtx, identity: UserIdentity) {
	const access = await accessForIdentity(ctx, identity);
	if (!access.role) return null;
	if (!access.noTill && access.customerAccess && (!ASSIGNED_WORK.some(key => canCustomer(access, key)) || !access.capabilities.checkout && !customerFeatureOn('visit'))) return null;
	const link = await ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique();
	if (!link) return null;
	const staff = await ctx.db.get(link.staffId);
	if (staff?.status !== 'active') return null;
	if (access.noTill) return { staff, reach: { visit: async () => true }, opens: () => true };
	return { staff, reach: reachReader(ctx, access), opens: opensQuestion(access) };
}

const TITLES = /^(?:mr|mrs|ms|miss|dr|khun|k|คุณ)(?:\.\s*|\s+)(?=\S)/i;
/** Who the service is for, as the therapist greets them: the first name and the villa of a linked stay. Never a surname, phone, email or note. */
async function guestsOf(ctx: QueryCtx, appointments: Doc<'appointments'>[]) {
	const erasing = await erasingProfiles(ctx, appointments.map(row => row.attendeeId));
	return await Promise.all(appointments.map(async row => {
		const name = row.attendeeId && erasing.has(row.attendeeId) || row.guestName === ERASED_NAME ? '' : row.guestName.trim().replace(TITLES, '').split(/\s+/)[0];
		const stay = row.bookingId && await ctx.db.get(row.bookingId), villa = stay && await ctx.db.get(stay.propertyId);
		return { ...(name ? { guest: name } : {}), ...(villa ? { villa: villa.name } : {}) };
	}));
}

export const listAssignedFulfillment = authenticatedQuery({
	args: seenOnArg,
	handler: async ctx => {
		const assigned = await assignedStaff(ctx, ctx.identity);
		if (!assigned) return null;
		const { staff, reach } = assigned;
		// eslint-disable-next-line convex-queries/no-clock -- which visits are still to do; asked again each day through `seenOn`
		const today = Date.now() - 86_400_000;
		const rows = await Promise.all(assignedStatuses.map(status => ctx.db.query('appointments')
			.withIndex('by_staffId_and_status_and_start', q => {
				const statusRange = q.eq('staffId', staff._id).eq('status', status);
				return status === 'booked' ? statusRange.gte('start', today) : statusRange;
			}).take(30)));
		const open = await Promise.all(rows.flat().map(async row => await reach.visit(row) ? [row] : []));
		const mine = open.flat().sort((a, b) => a.start - b.start), guests = await guestsOf(ctx, mine);
		return mine.map((appointment, index) => ({
			...guests[index], id: appointment._id, service: appointment.serviceNameSnapshot ?? 'Service', start: appointment.start, status: appointment.status,
		}));
	}
});

export const assignedFulfillment = authenticatedQuery({
	args: { appointmentId: v.string(), ...seenOnArg },
	handler: async (ctx, { appointmentId }) => {
		const assigned = await assignedStaff(ctx, ctx.identity);
		const id = ctx.db.normalizeId('appointments', appointmentId);
		if (!assigned || !id) return null;
		const appointment = await ctx.db.get(id);
		if (appointment?.staffId !== assigned.staff._id || !canFulfill(appointment.status) || !await assigned.reach.visit(appointment)) return null;
		const row = await appointmentIntake(ctx, appointment);
		const booking = row?.bookingAnswers ?? {};
		const later = row?.beforeServiceAnswers ?? {};
		const fields = row?.snapshot.fields ?? [];
		const shared = fields.filter(field => field.visibility === 'standard' && field.fulfillmentAudience === 'assigned' && assigned.opens(field));
		const answers = shared.flatMap(field => {
			const value = field.stage === 'booking' ? booking[field.key] : later[field.key];
			return value === undefined ? [] : [{ key: field.key, label: field.label, value }];
		});
		const pending = missingBeforeServiceAnswers(fields, later)
			.filter(field => field.visibility === 'standard' && field.fulfillmentAudience === 'assigned').map(field => field.label);
		const [guest] = await guestsOf(ctx, [appointment]);
		return { ...guest, service: appointment.serviceNameSnapshot ?? (await ctx.db.get(appointment.serviceId))?.name, start: appointment.start, answers, pending };
	}
});
