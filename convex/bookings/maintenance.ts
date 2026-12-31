import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../auth/model';
import type { MutationCtx } from '../_generated/server';
import { maintenancePaused } from '../lib/maintenance';
import { BOOKING_RULE_RANGES, bookingHoldExpiresAt } from '../shared/siteSettings';
import { getEffectiveSettings } from '../settings/model';
import { resortDateTime, resortLocalParts } from '../shared/time';
import { guestPolicyFrom } from '../shared/guestPolicy';
import { holdLapses } from '../shared/stayHold';
import { expireHold } from './private/maintenance';
import { readEnv } from '../lib/env';
import { engineOn } from '../notifications/model';
import { phoneLast4 } from '../shared/phone';

export const expireBookingHold = internalMutation({
  args: { bookingId: v.id('bookings'), expectedRevision: v.number() },
  handler: async (ctx, args) => {
    if (maintenancePaused()) return 0;
    const booking = await ctx.db.get(args.bookingId);
    // Closing the guest's transfer check runs expiry again, once; taking back its only payment does too.
    if (!booking || !holdLapses(booking)) return;
    // Staff edits bump the revision but must not disable expiry. Always re-read the
    // current status and deadline, so old timers also respect extended checkouts.
    const expiresAt = bookingHoldExpiresAt(booking);
    if (expiresAt > Date.now()) {
      await ctx.scheduler.runAt(expiresAt, internal.bookings.maintenance.expireBookingHold, args);
      return;
    }
    await expireHold(ctx, booking);
  }
});

/** A retry after a lost answer, and Undo, come within minutes: what they need of a save is forgotten after an hour. */
const SAVE_KEPT_MS = 60 * 60_000;

export const cleanStaySaves = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (maintenancePaused()) return 0;
    const rows = await ctx.db.query('staySaves').withIndex('by_savedAt', q => q.lt('savedAt', Date.now() - SAVE_KEPT_MS)).take(100);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === 100) await ctx.scheduler.runAfter(0, internal.bookings.maintenance.cleanStaySaves, {});
    return rows.length;
  },
});

export const expirePending = internalMutation({
  args: { cutoff: v.optional(v.number()), cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    if (maintenancePaused()) return 0;
    // Scan from the shortest supported hold, independently of today's settings.
    // Each booking's own deadline determines whether it may expire.
    const cutoff = args.cutoff ?? Date.now() - BOOKING_RULE_RANGES.unpaidHoldMinutes[0] * 60_000;
    const page = await ctx.db.query('bookings')
      .withIndex('by_status_createdAt', (q) => q.eq('status', 'pending').lt('createdAt', cutoff))
      .paginate({ numItems: 100, cursor: args.cursor ?? null });
    let expired = 0;
    for (const booking of page.page) {
      if (await expireHold(ctx, booking)) expired++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.bookings.maintenance.expirePending, { cutoff, cursor: page.continueCursor });
    return expired;
  },
});

/** Since when review requests go. A request looks back, so turning email on must not reach last week's guests. */
async function reviewsSince(ctx: MutationCtx) {
  const row = await ctx.db.query('reviewRequestStart').withIndex('by_key', q => q.eq('key', 'default')).unique();
  if (row) return row.since;
  const since = Date.now();
  await ctx.db.insert('reviewRequestStart', { key: 'default', since });
  return since;
}

export const queueLifecycleEmails = internalMutation({
  args: {
    kind: v.union(v.literal('preArrival'), v.literal('review')),
    cursor: v.optional(v.string()),
    today: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // The notifications engine has messages of its own for these.
    if (maintenancePaused() || await engineOn(ctx)) return 0;
    if (!readEnv('RESEND_API_KEY') || !readEnv('EMAIL_FROM')) {
      console.warn('RESEND_API_KEY or EMAIL_FROM not configured, skipping lifecycle emails');
      return 0;
    }
    // Booking dates are resort-local (Asia/Bangkok) calendar days, so "today" must be too.
    const today = args.today ?? resortLocalParts(Date.now()).date;
    const settings = await getEffectiveSettings(ctx), { bookingRules } = settings;
    const review = args.kind === 'review' ? { since: await reviewsSince(ctx), checkOutLocal: guestPolicyFrom(settings).checkOutLocal } : null;
    const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    const page = args.kind === 'preArrival'
      ? await ctx.db.query('bookings').withIndex('by_status_checkIn', q => q.eq('status', 'confirmed').gte('checkIn', day(1)).lte('checkIn', day(bookingRules.preArrivalDaysBefore))).paginate({ numItems: 50, cursor: args.cursor ?? null })
      : await ctx.db.query('bookings').withIndex('by_status_checkOut', q => q.eq('status', 'confirmed').gte('checkOut', day(-7)).lte('checkOut', day(-bookingRules.reviewDaysAfter))).paginate({ numItems: 50, cursor: args.cursor ?? null });
    let queued = 0;
    for (const booking of page.page) {
      if (!booking.guestEmail?.trim()) continue;
      if (args.kind === 'preArrival') {
        if (booking.preArrivalEmailQueuedAt) continue;
        await ctx.db.patch(booking._id, { preArrivalEmailQueuedAt: Date.now() });
        await ctx.scheduler.runAfter(0, internal.bookings.emails.sendPreArrival, { bookingId: booking._id });
      } else {
        // Only a guest who was checked in, and only a stay that was not over when these emails began.
        if (booking.reviewEmailQueuedAt || !booking.stayStatus || resortDateTime(booking.checkOut, booking.policySnapshot?.checkOutLocal ?? review!.checkOutLocal) <= review!.since) continue;
        await ctx.db.patch(booking._id, { reviewEmailQueuedAt: Date.now() });
        await ctx.scheduler.runAfter(0, internal.bookings.emails.sendReviewRequest, { bookingId: booking._id });
      }
      queued++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.bookings.maintenance.queueLifecycleEmails, { kind: args.kind, cursor: page.continueCursor, today });
    return queued;
  },
});

const PHONE_FILL_BATCH = 200;
/**
 * One-time fill, started by hand: gives stays saved before it the last four digits of the guest's phone,
 * so "phone ends 4821" finds them at any age, not only among the newest.
 * It takes the stays still without them, so it can be run again after any stop.
 * `npx convex run --prod bookings/maintenance:fillGuestPhoneEndings '{}'`
 */
export const fillGuestPhoneEndings = internalMutation({
  args: {},
  returns: v.object({ written: v.number(), isDone: v.boolean() }),
  handler: async (ctx) => {
    const rows = await ctx.db.query('bookings').withIndex('by_guestPhoneLast4', q => q.eq('guestPhoneLast4', undefined)).take(PHONE_FILL_BATCH);
    for (const booking of rows) await ctx.db.patch(booking._id, { guestPhoneLast4: phoneLast4(booking.guestPhoneDigits ?? booking.guestPhone.replace(/\D/g, '')) ?? '' });
    const isDone = rows.length < PHONE_FILL_BATCH;
    if (!isDone) await ctx.scheduler.runAfter(0, internal.bookings.maintenance.fillGuestPhoneEndings, {});
    return { written: rows.length, isDone };
  },
});
