import { v } from 'convex/values';
import { staffMutation, staffQuery } from '../../auth/model';
import { flags } from '../../lib/env';
import { requirePayOn } from '../private/pay/access';
import {
  addPayAdjustment, closePayMonth, markPayMonthPaid, monthExport, monthReport, removePayAdjustment, reopenPayMonth, undoPayMonthPaid,
} from '../private/pay/months';

/**
 * Pay › Month: the owner's monthly report, closing and reopening a month, marking it paid, manual bonuses and
 * deductions, and the payroll CSV rows. Owner only (`manageTeam`). Queries return `{ enabled: false }` while
 * STAFF_PAY_ENABLED is off; every write refuses. Nothing here moves money: Mark paid only records it.
 */

export const report = staffQuery({
  capability: 'manageTeam',
  args: { month: v.string() },
  handler: async (ctx, { month }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    return monthReport(ctx, month);
  },
});

export const exportRows = staffQuery({
  capability: 'manageTeam',
  args: { month: v.string() },
  handler: async (ctx, { month }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    return monthExport(ctx, month);
  },
});

export const close = staffMutation({
  capability: 'manageTeam',
  args: { month: v.string(), expectedRevision: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    return closePayMonth(ctx, { ...args, actor: ctx.staff.email });
  },
});

export const reopen = staffMutation({
  capability: 'manageTeam',
  args: { month: v.string(), reason: v.string(), expectedRevision: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    return reopenPayMonth(ctx, { ...args, actor: ctx.staff.email });
  },
});

export const markPaid = staffMutation({
  capability: 'manageTeam',
  args: { month: v.string(), expectedRevision: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    return markPayMonthPaid(ctx, { ...args, actor: ctx.staff.email });
  },
});

export const undoPaid = staffMutation({
  capability: 'manageTeam',
  args: { month: v.string(), expectedRevision: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    return undoPayMonthPaid(ctx, { ...args, actor: ctx.staff.email });
  },
});

export const addAdjustment = staffMutation({
  capability: 'manageTeam',
  args: { staffId: v.id('staff'), month: v.string(), amount: v.number(), label: v.string(), reason: v.string() },
  handler: async (ctx, args) => {
    requirePayOn();
    return addPayAdjustment(ctx, { ...args, actor: ctx.staff.email });
  },
});

export const removeAdjustment = staffMutation({
  capability: 'manageTeam',
  args: { lineId: v.id('payLines'), reason: v.string() },
  handler: async (ctx, args) => {
    requirePayOn();
    return removePayAdjustment(ctx, { ...args, actor: ctx.staff.email });
  },
});
