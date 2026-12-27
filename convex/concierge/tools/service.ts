import type { IntakeAnswers } from '../../shared/intakeRules';
import { internal } from '../../_generated/api';
import type { ActionCtx } from '../../_generated/server';
import { resortTodayIso } from '../../shared/time';
import { humanToolResult, presentMutationToolResult } from './presentation';
import type { ToolArgs, ToolContext } from './types';
export async function listServices(ctx: ActionCtx, fnArgs: ToolArgs, toolContext: ToolContext): Promise<string> {
  const filters = {
    ...(typeof fnArgs.category === 'string' ? { category: fnArgs.category } : {}),
    ...(typeof fnArgs.query === 'string' ? { query: fnArgs.query } : {}),
    ...(typeof fnArgs.limit === 'number' ? { limit: fnArgs.limit } : {})
  };
  const result = await ctx.runQuery(internal.services.publicServices.browseForChat, filters);
  const search = new URLSearchParams();
  if (filters.category) search.set('category', filters.category);
  if (filters.query) search.set('q', filters.query);
  return humanToolResult({ ...result, catalogUrl: `${toolContext.siteUrl?.replace(/\/+$/, '') ?? ''}/services${search.size ? `?${search}` : ''}` });
}

export async function checkServiceAvailability(ctx: ActionCtx, fnArgs: ToolArgs, toolContext: ToolContext): Promise<string> {
  const date = String(fnArgs.date ?? ''), today = resortTodayIso();
  // A slip in the year must not read as "no times left that day": the guest would hear that the spa is full.
  if (date < today) throw new Error(`${date} is in the past. Today is ${today}. Use the next such date, or ask the guest.`); // invariant-only: AI turn plumbing
  const result = await ctx.runQuery(internal.services.serviceBookings.checkServiceAvailability, {
    serviceSlug: String(fnArgs.serviceSlug ?? ''), date,
    ...(typeof fnArgs.durationMin === 'number' ? { durationMin: fnArgs.durationMin } : {}),
    ...(typeof fnArgs.time === 'string' ? { time: fnArgs.time } : {})
  });
  if ('needsDuration' in result) {
    const { sessionId, deadlineAt, durableTool } = toolContext;
    await ctx.runMutation(internal.bookings.bookings.invalidateChatProposal, {
      sessionId, kind: 'service',
      ...(deadlineAt !== undefined ? { deadlineAt } : {}),
      ...(durableTool ? { durableTurn: { eventId: durableTool.eventId, claimToken: durableTool.claimToken } } : {}),
    });
  }
  return humanToolResult(result);
}

const itemActions = ['add', 'change', 'remove', 'review'] as const;
function isItemAction(value: unknown): value is typeof itemActions[number] {
  return typeof value === 'string' && (itemActions as readonly string[]).includes(value);
}

export async function prepareServiceBooking(ctx: ActionCtx, fnName: 'prepare_service_booking', fnArgs: ToolArgs, toolContext: ToolContext): Promise<string> {
  // An unknown action must not fall back to "add" and grow the list the guest is editing.
  const action = fnArgs.action;
  if (action !== undefined && !isItemAction(action)) throw new Error('action must be add, change, remove or review.'); // invariant-only: AI turn plumbing
  const summary = await ctx.runMutation(internal.services.serviceBookings.prepareChatServiceBooking, {
    sessionId: toolContext.sessionId,
    ...(toolContext.durableTool ? { durableTool: toolContext.durableTool } : {}),
    ...(toolContext.deadlineAt !== undefined ? { deadlineAt: toolContext.deadlineAt } : {}),
    serviceSlug: String(fnArgs.serviceSlug ?? ''), date: String(fnArgs.date ?? ''),
    ...(typeof fnArgs.durationMin === 'number' ? { durationMin: fnArgs.durationMin } : {}),
    time: String(fnArgs.time ?? ''), guestName: String(fnArgs.guestName ?? ''),
    ...(typeof fnArgs.guestPhone === 'string' ? { guestPhone: fnArgs.guestPhone } : {}),
    ...(fnArgs.intakeAnswers ? { intakeAnswers: fnArgs.intakeAnswers as IntakeAnswers } : {}),
    ...(typeof fnArgs.staffPreference === 'string' ? { staffPreference: fnArgs.staffPreference } : {}),
    ...(action !== undefined ? { action } : {}),
    ...(typeof fnArgs.item === 'number' ? { item: fnArgs.item } : {})
  });
  return presentMutationToolResult({ name: fnName, result: summary }, toolContext.siteUrl);
}

export async function confirmServiceBooking(ctx: ActionCtx, fnName: 'confirm_service_booking', toolContext: ToolContext): Promise<string> {
  const result = await ctx.runMutation(internal.services.serviceBookings.confirmChatServiceBooking, {
    sessionId: toolContext.sessionId,
    ...(toolContext.durableTool ? { durableTool: toolContext.durableTool } : {}),
    expectedProposal: toolContext.serviceProposal ?? '',
    ...(toolContext.deadlineAt !== undefined ? { deadlineAt: toolContext.deadlineAt } : {})
  });
  return presentMutationToolResult({ name: fnName, result }, toolContext.siteUrl);
}
