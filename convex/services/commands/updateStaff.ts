import { v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import { adminMutation } from '../../auth/model';
import { deleteUnreferencedPhoto } from '../private/photos';
import { initializeWeeklyPattern, writeWeeklyPattern } from '../private/rosterHistory';
import { APPOINTMENT_LOOKBACK, boundedIntegrityRows, heldTime, staffBusyRanges } from '../private/serviceSlots';
import { blocksTime } from '../../shared/schedule';
import { archiveStaffRecord, attachAvatarUpload, hour, logService, logStaff, required, rest, staffColor, staffStatus, validateHours } from '../private/administration';
import { refuse, refuseOlderSave } from '../../shared/refuse';

const rowsKey = (rows: readonly { weekday: number; start: string; end: string; label?: string }[]) =>
	rows.map((row) => `${row.weekday} ${row.start} ${row.end} ${row.label ?? ''}`).sort().join('\n');

export const updateStaff = adminMutation({
	// `avatarStorageId`: an uploaded photo to attach, or null to remove the photo. `avatarUrl` sets an external URL.
	args: { staffId: v.id('staff'), name: v.optional(v.string()), role: v.optional(v.string()), avatarUrl: v.optional(v.string()), avatarStorageId: v.optional(v.union(v.id('_storage'), v.null())), color: v.optional(v.string()), status: v.optional(staffStatus), workingHours: v.optional(v.array(hour)), breaks: v.optional(v.array(rest)), expectedArchivedAt: v.optional(v.number()),
		// The `updatedAt` the form was opened with; a save over a newer one is refused.
		expectedUpdatedAt: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const staff = await ctx.db.get(args.staffId);
		if (!staff) refuse('not_found', 'Staff member not found');
		const { staffId, avatarStorageId, avatarUrl, expectedArchivedAt, expectedUpdatedAt, ...changes } = args;
		if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== staff.updatedAt) {
			// A lost answer sent again finds everything already stored: nothing to write, nothing to refuse.
			const stored = avatarStorageId === undefined && avatarUrl === undefined && (changes.name === undefined || changes.name.trim() === staff.name)
				&& (changes.role === undefined || changes.role.trim() === staff.role) && (changes.color === undefined || changes.color === staff.color)
				&& (changes.status === undefined || changes.status === staff.status)
				&& (changes.workingHours === undefined || rowsKey(changes.workingHours) === rowsKey(staff.workingHours))
				&& (changes.breaks === undefined || rowsKey(changes.breaks) === rowsKey(staff.breaks));
			if (stored) return;
			refuseOlderSave(staff.updatedAt, expectedUpdatedAt);
		}
		if (expectedArchivedAt !== undefined && (staff.status !== 'archived' || staff.updatedAt !== expectedArchivedAt)) {
			refuse('refused', 'This staff profile changed after archiving. Review the current profile before restoring.');
		}
		await initializeWeeklyPattern(ctx, staffId, admin.email);
		if (changes.status === 'archived' && staff.status !== 'archived') await archiveStaffRecord(ctx, staff, admin.email);
		validateHours(changes.workingHours ?? staff.workingHours);
		validateHours(changes.breaks ?? staff.breaks);
		if (changes.workingHours || changes.breaks) {
			// Install the proposed version before availability validation; failure rolls back version, log and profile together.
			await writeWeeklyPattern(ctx, staff, { workingHours: changes.workingHours ?? staff.workingHours, breaks: changes.breaks ?? staff.breaks }, admin.email);
			// New hours must still cover every upcoming appointment.
			const next = { ...staff, ...changes };
			const now = Date.now();
			for await (const appointment of boundedIntegrityRows(ctx.db.query('appointments').withIndex('by_staff_start', (q) =>
				q.eq('staffId', staffId).gte('start', now - APPOINTMENT_LOOKBACK)
			))) {
				if (appointment.blockedUntil <= now || !blocksTime(appointment)) continue;
				if ((await staffBusyRanges(ctx, next, appointment.start, appointment.blockedUntil, appointment._id, heldTime(appointment))).length) {
					refuse('refused', 'Reassign or cancel the appointments outside the new hours first');
				}
			}
		}
		if (avatarStorageId !== undefined && avatarUrl !== undefined) refuse('refused', 'Send either a photo upload or a photo URL');
		// Omitting both keeps the current photo, as does re-sending what is already saved.
		let photo: { avatarUrl?: string; avatarStorageId?: Id<'_storage'> } | null = null;
		if (avatarStorageId === null) photo = { avatarUrl: undefined, avatarStorageId: undefined };
		else if (avatarStorageId !== undefined) {
			if (avatarStorageId !== staff.avatarStorageId) photo = await attachAvatarUpload(ctx, avatarStorageId);
		} else if (avatarUrl !== undefined && (avatarUrl.trim() || undefined) !== staff.avatarUrl) {
			// A blank photo URL clears the photo.
			photo = { avatarUrl: avatarUrl.trim() || undefined, avatarStorageId: undefined };
		}
		await ctx.db.patch(staffId, {
			...changes,
			...(changes.name !== undefined ? { name: required(changes.name, 'Name') } : {}),
			...(changes.role !== undefined ? { role: required(changes.role, 'Role') } : {}),
			...(changes.color !== undefined ? { color: staffColor(changes.color) } : {}),
			...photo,
			...(staff.status === 'archived' ? { archivedAt: changes.status === 'active' ? undefined : staff.archivedAt ?? staff.updatedAt } : {}),
			updatedAt: Math.max(Date.now(), staff.updatedAt + 1)
		});
		if (staff.status === 'archived' && changes.status === 'active') {
			for (const serviceId of staff.archivedServiceIds ?? []) {
				const service = await ctx.db.get(serviceId);
				if (!service || service.staffIds.includes(staffId)) continue;
				if (service.staffIds.length >= 200) refuse('refused', 'Too many service assignments to restore safely');
				const assignments = { staffIds: [...service.staffIds, staffId], revision: (service.revision ?? 0) + 1, updatedAt: Date.now() };
				await ctx.db.patch(serviceId, assignments);
				await logService(ctx, service, { ...service, ...assignments }, admin.email, 'staff_restored');
			}
			await ctx.db.patch(staffId, { archivedServiceIds: undefined });
		}
		await logStaff(ctx, staff, (await ctx.db.get(staffId))!, admin.email, 'updated');
		// Last, and in this transaction: a failed save rolls the delete back and keeps the old photo.
		if (photo && staff.avatarStorageId) {
			await deleteUnreferencedPhoto(ctx, staff.avatarStorageId, staff.avatarUrl, staffId);
		}
	}
});
