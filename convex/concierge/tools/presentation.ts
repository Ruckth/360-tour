import type { FunctionReturnType } from 'convex/server';
import type { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import { resortLocalParts } from '../../shared/time';
import { satangToBaht } from '../../shared/money';
import { pendingServiceList, serviceListBooked, type ServiceQuote } from '../../shared/serviceChatContact';

type MutationResults = {
  prepare_booking: FunctionReturnType<typeof internal.bookings.bookings.prepareChatBooking>;
  confirm_booking: FunctionReturnType<typeof internal.bookings.bookings.confirmChatBooking>;
  prepare_service_booking: FunctionReturnType<typeof internal.services.serviceBookings.prepareChatServiceBooking>;
  confirm_service_booking: FunctionReturnType<typeof internal.services.serviceBookings.confirmChatServiceBooking>;
  cancel_booking: FunctionReturnType<typeof internal.bookings.bookings.cancelChatBooking> | FunctionReturnType<typeof internal.services.serviceBookings.cancelChatServiceBooking>;
};

export type MutationToolResult = { [Name in keyof MutationResults]: { name: Name; result: MutationResults[Name] } }[keyof MutationResults];

export function bookingPaymentUrl(siteUrl: string | undefined, bookingId: string, accessToken: string) {
  return `${siteUrl?.replace(/\/+$/, '') ?? ''}/booking/pay?bookingId=${bookingId}&token=${accessToken}`;
}

export function servicePaymentUrl(siteUrl: string | undefined, appointmentId: string, accessToken: string) {
  return `${siteUrl?.replace(/\/+$/, '') ?? ''}/booking/pay?appointmentId=${appointmentId}&token=${accessToken}`;
}

function proposalUrl(siteUrl: string | undefined, token: string, couponCode?: string) {
  return `${siteUrl?.replace(/\/+$/, '') ?? ''}/booking/pay?proposal=${encodeURIComponent(token)}${couponCode ? `&coupon=${encodeURIComponent(couponCode)}` : ''}`;
}

type ConfirmedService = Exclude<MutationResults['confirm_service_booking'], { error: string } | { items: unknown[] }>;

/** Proposal and offer identities are server fences, never shown to the model. */
function preparedServiceItem<T extends object>(item: T) {
  const { intakeProposalId, offerVersion, ...summary } = item as T & { intakeProposalId?: string; offerVersion?: string };
  void intakeProposalId;
  void offerVersion;
  return summary;
}

function confirmedServiceItem<T extends ConfirmedService>(item: T, siteUrl?: string) {
  const { accessToken, paymentRequired, depositPaid, offerVersion, ...confirmed } = item as T & { offerVersion?: string };
  void offerVersion;
  if (paymentRequired && accessToken) {
    return {
      ...confirmed,
      status: depositPaid ? 'deposit_paid' : 'pending_deposit',
      ...(!depositPaid ? {
        paymentUrl: servicePaymentUrl(siteUrl, confirmed.appointmentId, accessToken),
        next: 'Share the confirmation code, price range, deposit due now, pricing conditions, cancellation terms, and paymentUrl exactly as returned. The slot is held pending deposit payment.',
      } : {}),
    };
  }
  return confirmed;
}

/** Raw mutation results stay in satang at rest. Both live execution and recovery present them here once. */
export function presentMutationToolResult(write: MutationToolResult, siteUrl?: string): string {
  switch (write.name) {
    case 'prepare_booking': {
      const { confirmToken, ...details } = write.result;
      return humanToolResult({ ...details, confirmUrl: proposalUrl(siteUrl, confirmToken, details.coupon?.code), next: 'Read back the cancellationPolicy word for word and the unpaidHoldMinutes hold, then share confirmUrl as "Confirm & pay", or offer replying "yes". No booking or hold exists until confirmation.' });
    }
    case 'confirm_booking': {
      const booking = write.result;
      if (booking.needsReview) {
        const { confirmToken, ...quote } = booking.quote;
        // policyChanged: the booking terms moved since the last summary (W11), not the price.
        return humanToolResult({ ...quote, needsReview: true, policyChanged: booking.policyChanged, confirmUrl: proposalUrl(siteUrl, confirmToken, quote.coupon?.code) });
      }
      return humanToolResult({
        confirmationCode: booking.confirmationCode,
        property: booking.property, checkIn: booking.checkIn, checkOut: booking.checkOut, guests: booking.guests, nights: booking.nights,
        status: booking.paymentStatus === 'paid' ? 'paid' : 'pending_payment',
        total: booking.total, currency: booking.currency,
        ...(booking.coupon ? { coupon: booking.coupon } : {}),
        ...(booking.paymentStatus === 'pending' && booking.accessToken ? { paymentUrl: bookingPaymentUrl(siteUrl, booking.bookingId, booking.accessToken) } : {}),
        alreadyConfirmed: booking.alreadyConfirmed,
      });
    }
    case 'prepare_service_booking': {
      if ('needsDuration' in write.result) return humanToolResult({ ...write.result, next: 'Ask the guest which duration they would like.' });
      if ('error' in write.result) return humanToolResult(write.result);
      if ('items' in write.result) {
        const list = write.result;
        if (!list.items.length) return humanToolResult(list);
        const items = list.items.map(preparedServiceItem);
        const ranged = items.some(item => 'pricingMode' in item && item.pricingMode === 'range');
        return humanToolResult({
          ...list, items,
          next: `Read back every item (guest, service, date, time, duration, staff, price) and the total${ranged ? ' of the fixed-price items, plus each price range, deposit, pricing conditions and cancellation terms and the deposit due now' : ''}, then ask the guest to reply "yes" once to book all of them. Nothing is booked yet.`,
        });
      }
      const summary = preparedServiceItem(write.result);
      if ('pricingMode' in summary && summary.pricingMode === 'range') {
        return humanToolResult({
          ...summary,
          next: 'Read back the price range, deposit due to reserve, pricing conditions, and cancellation terms, and ask the guest to reply "yes" to reserve and receive the deposit payment link.',
        });
      }
      return humanToolResult({ ...summary, next: 'Read back the booking details and ask the guest to reply "yes" to confirm.' });
    }
    case 'confirm_service_booking': {
      if ('error' in write.result) return humanToolResult(write.result);
      if ('items' in write.result) {
        const items = write.result.items.map(item => confirmedServiceItem(item, siteUrl));
        return humanToolResult({
          ...write.result, items,
          ...(items.some(item => 'paymentUrl' in item) ? { next: 'Share every confirmation code, and for range-priced items the price range, deposit due now, pricing conditions, cancellation terms and that item\'s paymentUrl exactly as returned.' } : {}),
        });
      }
      return humanToolResult(confirmedServiceItem(write.result, siteUrl));
    }
    case 'cancel_booking':
      return humanToolResult(write.result.state === 'needs_confirmation' ? { ...write.result, next: 'Ask the guest to reply "yes" to cancel this booking.' } : write.result);
  }
}

/** Stored JSON was written by these mutations; the discriminant restores its typed presentation contract. */
export function presentStoredToolResult(write: { name: string; resultJson: string }, siteUrl?: string): string {
  const result: unknown = JSON.parse(write.resultJson);
  if (result && typeof result === 'object' && ('error' in result || ('ok' in result && result.ok === false))) return humanToolResult(result);
  switch (write.name) {
    case 'prepare_booking':
    case 'confirm_booking':
    case 'prepare_service_booking':
    case 'confirm_service_booking':
    case 'cancel_booking':
      return presentMutationToolResult({ name: write.name, result } as MutationToolResult, siteUrl);
    default:
      return humanToolResult({ error: 'Unknown stored tool operation' });
  }
}

function serviceSummaryIsCurrent(result: Record<string, unknown>, pending: ServiceQuote) {
  const { date, time } = resortLocalParts(pending.start);
  return result.intakeProposalId === pending.intakeProposalId && result.offerVersion === pending.rangeOffer?.version && result.service === pending.serviceName && result.date === date && result.time === time &&
    result.durationMin === pending.durationMin && result.price === pending.price && result.currency === pending.currency && result.guestName === pending.guestName && result.guestPhone === pending.guestPhone;
}

/** Also fence results written before replacement intents were recorded, or invalidated outside this turn. */
export function storedProposalIsCurrent(write: { name: string; resultJson: string }, session: Doc<'conversations'>): boolean {
  const result = JSON.parse(write.resultJson) as Record<string, unknown>;
  if (result.error || result.ok === false) return false;
  if (write.name === 'prepare_booking' || (write.name === 'confirm_booking' && result.needsReview === true)) {
    const quote = write.name === 'confirm_booking' ? result.quote as MutationResults['prepare_booking'] : result;
    const pending = session.pendingBookingQuote;
    return !!pending?.proposalId && typeof quote.confirmToken === 'string' && quote.confirmToken.startsWith(`${session._id}.${pending.proposalId}.${pending.expiresAt}.`);
  }
  if (write.name === 'prepare_service_booking') {
    const list = pendingServiceList(session);
    const open = list && !list.reviewRequired && !serviceListBooked(list.items) ? list.items : [];
    if (result.needsDuration === true) return !open.length;
    const summaries = Array.isArray(result.items) ? result.items as Record<string, unknown>[] : [result];
    const sharedPhone = Array.isArray(result.items) ? { guestPhone: result.guestPhone } : {};
    return summaries.length === open.length && summaries.every((summary, index) => serviceSummaryIsCurrent({ ...summary, ...sharedPhone }, open[index]));
  }
  return true;
}

/** LLM/tool output is a presentation boundary; IDs, counts and timestamps retain their units. */
export function humanToolResult(value: unknown): string {
  const currencyFields = new Set(['price', 'pricePerNight', 'minimum', 'maximum', 'deposit', 'nightlyMinimum', 'nightlyMaximum', 'minimumTotal', 'maximumTotal', 'dueNow', 'nightlyRate', 'directPrice', 'totalDirect', 'totalOTA', 'listedTotal', 'discountPercent', 'discountAmount', 'directTotal', 'maxSavings', 'total', 'subtotal', 'discount', 'amount', 'saving', 'fee', 'owed', 'amountPaid', 'amountOwed', 'amountRefunded', 'minEligibleSubtotal', 'eligibleSubtotal']);
  return JSON.stringify(value, (key, item) => typeof item === 'number' && currencyFields.has(key) ? satangToBaht(item) : item);
}
