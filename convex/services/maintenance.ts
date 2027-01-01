import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../auth/model';
import { maintenancePaused } from '../lib/maintenance';
import { addDays } from '../shared/dates';
import { resortTodayIso } from '../shared/time';
import { appointmentHoldExpiresAt, isPendingServiceHold } from '../shared/serviceRange';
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

/** A retry after a lost answer, and Undo, come within minutes: what they need of a save is forgotten after an hour. */
const SAVE_KEPT_MS = 60 * 60_000;

export const cleanAppointmentSaves = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (maintenancePaused()) return 0;
    const rows = await ctx.db.query('appointmentSaves').withIndex('by_savedAt', q => q.lt('savedAt', Date.now() - SAVE_KEPT_MS)).take(100);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === 100) await ctx.scheduler.runAfter(0, internal.services.maintenance.cleanAppointmentSaves, {});
    return rows.length;
  },
});

/** A day after it has passed somebody may still ask who waited; a month later nobody does. */
const WAITED_DAYS = 30;

/** Once a day: whoever came off the waiting list, and those whose wished day is 30 days ago, with their names and phones. */
export const cleanWaiting = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (maintenancePaused()) return 0;
    const before = addDays(resortTodayIso(Date.now()), -WAITED_DAYS);
    const gone = await ctx.db.query('spaWaiting').withIndex('by_goneAt_and_date', q => q.gt('goneAt', 0).lt('goneAt', Date.now() - SAVE_KEPT_MS)).take(100);
    const old = await ctx.db.query('spaWaiting').withIndex('by_goneAt_and_date', q => q.eq('goneAt', undefined).lt('date', before)).take(100);
    for (const row of [...gone, ...old]) await ctx.db.delete(row._id);
    if (gone.length === 100 || old.length === 100) await ctx.scheduler.runAfter(0, internal.services.maintenance.cleanWaiting, {});
    return gone.length + old.length;
  },
});

/** Releases one unpaid ranged appointment hold when its hold window expires. */
export const expireAppointmentHold = internalMutation({
  args: { appointmentId: v.id('appointments'), expectedRevision: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (maintenancePaused()) return false;
    const appointment = await ctx.db.get(args.appointmentId);
    if (!appointment || !isPendingServiceHold(appointment)) {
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
      if (!isPendingServiceHold(appointment)) {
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
