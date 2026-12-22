import { api, internal } from '../../_generated/api';
import type { ActionCtx } from '../../_generated/server';
import { bookingPaymentUrl, humanToolResult, presentMutationToolResult, servicePaymentUrl } from './presentation';
import type { ToolArgs, ToolContext } from './types';
export async function previewCoupon(ctx: ActionCtx, fnArgs: ToolArgs, toolContext: ToolContext): Promise<string> {
  const quote = await ctx.runQuery(internal.bookings.bookings.previewChatCoupon, {
    sessionId: toolContext.sessionId, couponCode: String(fnArgs.couponCode), propertySlug: String(fnArgs.propertySlug),
    checkIn: String(fnArgs.checkIn), checkOut: String(fnArgs.checkOut), ...(typeof fnArgs.guests === 'number' ? { guests: fnArgs.guests } : {})
  });
  const params = new URLSearchParams({ unit: quote.propertySlug, checkin: quote.checkIn, checkout: quote.checkOut, guests: String(quote.guests), coupon: quote.coupon?.code ?? '' });
  return humanToolResult({ ...quote, bookingUrl: `${toolContext.siteUrl?.replace(/\/+$/, '') ?? ''}/booking?${params}` });
}

export async function prepareBooking(ctx: ActionCtx, fnName: 'prepare_booking', fnArgs: ToolArgs, toolContext: ToolContext): Promise<string> {
  const propertySlug = String(fnArgs.propertySlug ?? '');
  const property = await ctx.runQuery(api.catalog.properties.getOtaComparison, { slug: propertySlug });
  if (property?.rangedPrice) {
    // The same date, capacity and free-night checks a fixed-price villa gets before it offers a booking.
    await ctx.runQuery(internal.bookings.bookings.checkChatRangedStay, {
      propertySlug, checkIn: String(fnArgs.checkIn ?? ''), checkOut: String(fnArgs.checkOut ?? ''), guests: Number(fnArgs.guests)
    });
    const params = new URLSearchParams({ unit: propertySlug, checkin: String(fnArgs.checkIn ?? ''),
      checkout: String(fnArgs.checkOut ?? ''), guests: String(fnArgs.guests ?? 1) });
    return humanToolResult({
      propertySlug,
      bookingUrl: `${toolContext.siteUrl?.replace(/\/+$/, '') ?? ''}/booking?${params}`,
      next: 'Send the booking link so the guest can review the villa price range, deposit and cancellation terms before paying.',
    });
  }
  const summary = await ctx.runMutation(internal.bookings.bookings.prepareChatBooking, {
    sessionId: toolContext.sessionId,
    ...(toolContext.durableTool ? { durableTool: toolContext.durableTool } : {}),
    ...(toolContext.deadlineAt !== undefined ? { deadlineAt: toolContext.deadlineAt } : {}),
    propertySlug: String(fnArgs.propertySlug ?? ''),
    checkIn: String(fnArgs.checkIn ?? ''),
    checkOut: String(fnArgs.checkOut ?? ''),
    guests: Number(fnArgs.guests),
    guestName: String(fnArgs.guestName ?? ''),
    ...(typeof fnArgs.guestPhone === 'string' ? { guestPhone: fnArgs.guestPhone } : {}),
    ...(typeof fnArgs.couponCode === 'string' ? { couponCode: fnArgs.couponCode } : {})
  });
  return presentMutationToolResult({ name: fnName, result: summary }, toolContext.siteUrl);
}

export async function confirmBooking(ctx: ActionCtx, fnName: 'confirm_booking', toolContext: ToolContext): Promise<string> {
  const booking = await ctx.runMutation(internal.bookings.bookings.confirmChatBooking, {
    sessionId: toolContext.sessionId,
    ...(toolContext.durableTool ? { durableTool: toolContext.durableTool } : {}),
    expectedProposal: toolContext.bookingProposal ?? '',
    ...(toolContext.deadlineAt !== undefined ? { deadlineAt: toolContext.deadlineAt } : {})
  });
  return presentMutationToolResult({ name: fnName, result: booking }, toolContext.siteUrl);
}

export async function getMyBookings(ctx: ActionCtx, toolContext: ToolContext): Promise<string> {
  const [bookings, services] = await Promise.all([
    ctx.runQuery(internal.bookings.bookings.listChatGuestBookings, { sessionId: toolContext.sessionId }),
    ctx.runQuery(internal.services.serviceBookings.listChatGuestServiceBookings, { sessionId: toolContext.sessionId })
  ]);
  return humanToolResult({
    bookings: bookings.map(({ bookingId, accessToken, ...booking }) => ({
      ...booking,
      ...(accessToken ? { paymentUrl: bookingPaymentUrl(toolContext.siteUrl, bookingId, accessToken) } : {})
    })),
    services: services.map(({ appointmentId, accessToken, ...service }) => ({
      ...service,
      ...(accessToken ? { paymentUrl: servicePaymentUrl(toolContext.siteUrl, appointmentId, accessToken) } : {})
    }))
  });
}

export async function cancelBooking(ctx: ActionCtx, fnName: 'cancel_booking', fnArgs: ToolArgs, toolContext: ToolContext): Promise<string> {
  const reference = String(fnArgs.reference ?? '');
  const result = await ctx.runMutation(reference.trim().toUpperCase().startsWith('SVC-')
    ? internal.services.serviceBookings.cancelChatServiceBooking : internal.bookings.bookings.cancelChatBooking, {
    sessionId: toolContext.sessionId,
    ...(toolContext.durableTool ? { durableTool: toolContext.durableTool } : {}),
    reference,
    turnStartedAt: toolContext.turnStartedAt,
    ...(toolContext.deadlineAt !== undefined ? { deadlineAt: toolContext.deadlineAt } : {})
  });
  return presentMutationToolResult({ name: fnName, result }, toolContext.siteUrl);
}
