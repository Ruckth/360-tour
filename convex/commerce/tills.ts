import { ConvexError, v } from 'convex/values';
import { appendRecordHistory } from '../audit/model';
import { staffMutation, staffQuery } from '../auth/model';
import { reserveWrites } from '../lib/readBudget';
import {
  ensurePaymentTill, findPaymentTill, openPaymentAttempts, paymentTillLabel, paymentTills, retirePaymentTill, validPaymentDeviceKey,
} from '../pos/model';
import { refuseReload } from './private/paymentAdmission';

/*
 * The devices that take payment. A browser becomes a till the first time Checkout opens on it, and a
 * payment belongs to one till (pos/private/paymentAttempt.ts). A manager retires a lost or replaced one.
 */

/** Checkout opened on this device: its till, made the first time. A retired device never takes payment again. */
export const acknowledge = staffMutation({
  capability: 'checkout',
  args: { deviceKey: v.string() },
  returns: v.object({ tillId: v.id('tills') }),
  handler: async (ctx, { deviceKey }) => {
    if (!validPaymentDeviceKey(deviceKey)) refuseReload();
    const till = await findPaymentTill(ctx, await ensurePaymentTill(ctx, deviceKey));
    if (till?.key !== 'payment') refuseReload();
    return { tillId: till._id };
  },
});

/** Settings › Checkout rules: the tills that can take payment, newest first, and when each first opened Checkout. */
export const list = staffQuery({
  capability: 'operations',
  args: {},
  returns: v.object({ tills: v.array(v.object({ tillId: v.id('tills'), label: v.string(), name: v.optional(v.string()), since: v.number() })), more: v.boolean() }),
  handler: async ctx => {
    const { tills, more } = await paymentTills(ctx);
    return { tills: await Promise.all(tills.map(async till => ({ tillId: till._id, label: await paymentTillLabel(ctx, till), name: till.name, since: till._creationTime }))), more };
  },
});

const NAME_LENGTH = 30;

/** A manager's name for a till, shown in hand-over, on a locked bill and in Settings; an empty one takes it off. */
export const rename = staffMutation({
  capability: 'approve',
  args: { tillId: v.id('tills'), name: v.string() },
  returns: v.null(),
  handler: async (ctx, { tillId, name }) => {
    const clean = name.trim();
    if (clean.length > NAME_LENGTH) throw new ConvexError({ code: 'TILL_NAME_TOO_LONG', message: `Keep the name to ${NAME_LENGTH} characters.` });
    const till = await findPaymentTill(ctx, tillId);
    if (!till || till.key === 'retired') throw new ConvexError({ code: 'TILL_NOT_FOUND', message: 'This till is no longer in use.' });
    reserveWrites(ctx, 1);
    await ctx.db.patch('tills', till._id, { name: clean || undefined });
    return null;
  },
});

/** Takes a lost or replaced till out of use once its payments are finished: it can't take or receive one again. */
export const retire = staffMutation({
  capability: 'approve',
  args: { tillId: v.id('tills'), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { tillId, reason }) => {
    const clean = reason.trim();
    if (!clean || clean.length > 500) {
      throw new ConvexError({ code: 'INVALID_ADJUSTMENT_REASON', message: 'Enter a reason (1–500 characters).' });
    }
    const till = await findPaymentTill(ctx, tillId);
    if (!till || till.key === 'default') {
      throw new ConvexError({ code: 'TILL_NOT_RETIREABLE', message: 'This till cannot be retired.' });
    }
    if (till.key === 'retired') return null;
    const { attempts, moreAttempts } = await openPaymentAttempts(ctx);
    if (moreAttempts || attempts.some(attempt => attempt.tillId === till._id)) {
      throw new ConvexError({ code: 'PAYMENTS_STILL_OPEN', message: 'Finish this till’s open payments before retiring it.' });
    }
    const at = Date.now();
    await retirePaymentTill(ctx, till, { at, actor: ctx.staff.email, reason: clean });
    reserveWrites(ctx, 1);
    await appendRecordHistory(ctx, {
      entityType: 'till', entityId: till._id, actor: ctx.staff.email, kind: 'till_retired',
      after: { tillKey: await paymentTillLabel(ctx, till), reason: clean, retiredAt: at },
    });
    return null;
  },
});
