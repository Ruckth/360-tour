import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { stepJob } from '../notifications/private/engine';
import { at, config, resort } from './notifications.test-support';

/** A resort with a therapist and two services, booked through the desk's own commands. */
const HOURS = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '07:00', end: '22:00' }));
const commands = api.services.commands;

export async function spa(row?: Parameters<typeof resort>[0], options?: Parameters<typeof resort>[1]) {
	const world = await resort(row, options);
	const { t, admin, settle, read } = world;
	const therapist = (name: string) => admin.mutation(commands.createStaff.createStaff, { name, role: 'Therapist', color: '#0f766e', workingHours: HOURS, breaks: [] });
	const staffId = await therapist('Mali Sample'), otherStaffId = await therapist('Dao Sample');
	const service = (slug: string, name: string, extra: Record<string, unknown> = {}) => admin.mutation(commands.createService.createService, {
		slug, name, description: 'Sample', category: 'Spa', durationMin: 60, bufferMin: 0, price: 150_000, currency: 'THB', staffIds: [staffId, otherStaffId], ...extra,
	});
	const serviceId = await service('thai-massage-sample', 'Thai massage');
	const appointment = (id: Id<'appointments'>) => t.run(async (ctx) => (await ctx.db.get(id))!);
	const revision = async (id: Id<'appointments'>) => (await appointment(id)).revision ?? 0;
	/** Booked at the desk for `days` from the start, at this time. */
	const desk = async (days: number, time: string, extra: Record<string, unknown> = {}) => {
		const { appointmentId } = await admin.mutation(commands.createAppointment.createAppointment, {
			serviceId, staffId, start: at(days, time), guestName: 'Sample Guest', guestPhone: '+66810000001', guestEmail: 'guest@example.com', ...extra,
		});
		await settle();
		return appointmentId;
	};
	const move = async (id: Id<'appointments'>, days: number, time: string, staff = staffId) => {
		await admin.mutation(commands.rescheduleAppointment.rescheduleAppointment, { appointmentId: id, expectedRevision: await revision(id), start: at(days, time), staffId: staff });
		await settle();
	};
	const cancel = async (id: Id<'appointments'>) => {
		await admin.mutation(commands.cancelAppointment.cancelAppointment, { appointmentId: id, expectedRevision: await revision(id), reason: 'Private staff remark' });
		await settle();
	};
	/** Past the wait for more of the same day, and nothing else. */
	const gathered = () => world.until(Date.now() + 20 * 60_000, []);
	const messages = () => t.run(async (ctx) => (await ctx.db.query('notificationJobs').collect()).map((job) => `${job.message} ${job.state}${job.reason ? ` ${job.reason}` : ''}`));
	return { ...world, read, staffId, otherStaffId, serviceId, service, desk, move, cancel, gathered, appointment, appointmentRevision: revision, messages };
}

/** For other areas' tests, to see what their own entry point asks to be told. */
export async function sendingOn(t: { run: <T>(work: (ctx: MutationCtx) => Promise<T>) => Promise<T> }) {
	await t.run(async (ctx) => { await ctx.db.insert('notificationSettings', { key: 'default', on: true, since: Date.now(), config: config(), revision: 1, updatedAt: Date.now(), updatedBy: 'desk@example.com' }); });
	/** `waited`: after the few minutes in which more could still have happened. */
	return ({ waited = false } = {}) => t.run(async (ctx) => {
		if (waited) for (const job of await ctx.db.query('notificationJobs').collect()) await stepJob(ctx, job._id, job.nextAt);
		return (await ctx.db.query('notificationJobs').collect()).map((job) => `${job.message} ${job.state} ${job.version}`);
	});
}

export { at, config };
