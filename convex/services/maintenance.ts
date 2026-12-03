import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../_generated/server';
import { maintenancePaused } from '../lib/maintenance';
import { appointmentHoldExpiresAt } from '../shared/serviceRange';
import { STAFF_AVATAR_UPLOAD_TTL_MS } from './private/administration';
import { recordAppointmentChange } from './private/appointmentChanges';

/** Staff and service photo uploads that were never attached (failed or abandoned saves). Attached photos have no row here. */
export const cleanStaffAvatarUploads = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (maintenancePaused()) return 0;
    const rows = await ctx.db.query('staffAvatarUploads').withIndex('by_createdAt', q => q.lt('createdAt', Date.now() - STAFF_AVATAR_UPLOAD_TTL_MS)).take(100);
    for (const row of rows) {
      if (await ctx.db.system.get(row.storageId)) await ctx.storage.delete(row.storageId);
      await ctx.db.delete(row._id);
    }
    if (rows.length === 100) await ctx.scheduler.runAfter(0, internal.services.maintenance.cleanStaffAvatarUploads, {});
  },
});

/** Releases one unpaid ranged appointment hold when its hold window expires. */
export const expireAppointmentHold = internalMutation({
  args: { appointmentId: v.id('appointments'), expectedRevision: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (maintenancePaused()) return false;
    const appointment = await ctx.db.get(args.appointmentId);
    if (!appointment || appointment.status !== 'booked' || !appointment.rangeOffer || appointment.coverage || appointment.amountPaid > 0) {
      return false;
    }
    if (args.expectedRevision !== undefined && (appointment.revision ?? 0) !== args.expectedRevision) return false;
    const now = Date.now();
    if (appointmentHoldExpiresAt(appointment) > now) return false;
    await recordAppointmentChange(ctx, appointment, {
      status: 'cancelled',
      cancelledAt: now,
      cancelledBy: 'system:expiry',
      cancellationReason: 'Deposit hold expired',
      holdExpiresAt: undefined,
      stripeCheckoutUrl: undefined,
      checkoutRequest: undefined,
    }, { actor: 'system:expiry', kind: 'cancelled', reason: 'Deposit hold expired' });
    return true;
  },
});

/** Periodic sweep for expired unpaid ranged appointment holds. */
export const expirePendingHolds = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (maintenancePaused()) return 0;
    const now = Date.now();
    const candidates = await ctx.db
      .query('appointments')
      .withIndex('by_holdExpiresAt', q => q.gt('holdExpiresAt', 0).lte('holdExpiresAt', now))
      .take(100);
    let expired = 0;
    for (const appointment of candidates) {
      if (appointment.status !== 'booked' || !appointment.rangeOffer || appointment.coverage || appointment.amountPaid > 0) {
        await ctx.db.patch(appointment._id, { holdExpiresAt: undefined });
        continue;
      }
      if (appointmentHoldExpiresAt(appointment) > now) continue;
      await recordAppointmentChange(ctx, appointment, {
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: 'system:expiry',
        cancellationReason: 'Deposit hold expired',
        holdExpiresAt: undefined,
        stripeCheckoutUrl: undefined,
        checkoutRequest: undefined,
      }, { actor: 'system:expiry', kind: 'cancelled', reason: 'Deposit hold expired' });
      expired++;
    }
    if (candidates.length === 100) await ctx.scheduler.runAfter(0, internal.services.maintenance.expirePendingHolds, {});
    return expired;
  },
});
