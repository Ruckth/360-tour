import { couponNotUsedValidator, stayRangeOfferValidator } from '../shared/stayRange';
import { v } from 'convex/values';
import { chatCouponValidator } from '../shared/chatCouponTypes';
import { stayTermsValidator } from '../shared/guestPolicyValidators';

/** Sent by the guest's page: the booking terms version it displayed and the language it used. */
export const acceptedTermsInput = v.object({ version: v.string(), locale: v.string() });

/** Stored once on the booking when the guest agreed online (bookings/private/bookingTerms.ts). Never edited. */
export const termsAcceptanceValidator = v.object({
	version: v.string(),
	termsVersion: v.string(),
	locale: v.string(),
	/** The exact cancellation policy text shown, copied from settings at acceptance. */
	cancellationPolicy: v.string(),
	acceptedAt: v.number(),
	via: v.union(v.literal('booking_form'), v.literal('proposal_link'), v.literal('payment_link'))
});

/** A cancellation that departs from the policy: who (owner or manager), when and why. */
export const cancellationExceptionValidator = v.object({ reason: v.string(), by: v.string(), at: v.number() });

/** The current guest terms, for the booking form. */
export const bookingsGetBookingTermsResult = v.object({ version: v.string(), cancellationPolicy: v.string() });

export const bookingsCreateResult = v.object({
  bookingId: v.id('bookings'),
  accessToken: v.string(),
  quotedTotal: v.optional(v.number()),
});

export const bookingsGetByIdResult = v.union(v.null(), v.object({
"_id": v.id("bookings"),
"checkIn": v.string(),
"checkOut": v.string(),
"guests": v.number(),
"nights": v.number(),
"subtotal": v.number(),
"discountAmount": v.number(),
"customPrice": v.boolean(),
"promotion": v.optional(v.object({
"code": v.string(),
"couponVersion": v.number(),
"discount": v.number(),
"invitedBy": v.optional(v.string()),
})),
"total": v.number(),
"currency": v.string(),
"paymentStatus": v.union(v.literal("pending"), v.literal("paid"), v.literal("failed"), v.literal("refunded")),
"status": v.union(v.literal("pending"), v.literal("confirmed"), v.literal("cancelled"), v.literal("completed")),
"confirmationCode": v.optional(v.string()),
"invoiceNumber": v.optional(v.string()),
"receiptNumber": v.optional(v.string()),
"propertyName": v.optional(v.string()),
"rangeOffer": v.optional(stayRangeOfferValidator),
"rangeFinal": v.optional(v.object({ rate: v.number(), condition: v.string(), couponCode: v.optional(v.string()), couponNotUsed: v.optional(couponNotUsedValidator) })),
"rangeRevision": v.optional(v.number()),
"netPaid": v.optional(v.number()),
"rangeDeposits": v.optional(v.array(v.object({
  id: v.id("bookingPayments"), amount: v.number(), currency: v.string(), offer: v.optional(stayRangeOfferValidator),
}))),
"rangeDepositsTruncated": v.optional(v.boolean()),
"pendingTerms": v.optional(bookingsGetBookingTermsResult),
"payState": v.union(v.literal("payable"), v.literal("settled"), v.literal("expired"), v.literal("closed")),
"amountDue": v.number(),
"holdExpiresAt": v.optional(v.number()),
"paymentProcessing": v.optional(v.boolean()),
"terms": stayTermsValidator,
"checkInLocal": v.string(),
"checkOutLocal": v.string(),
"calendarId": v.string(),
"calendarSequence": v.number(),
"amountPaid": v.number(),
}));

export const bookingsGetConfirmProposalStatusResult = v.union(v.literal("summary_expired"), v.literal("hold_expired"), v.literal("settled"), v.literal("unavailable"));

export const bookingsGetConfirmProposalResult = v.union(v.null(), v.object({
"subtotal": v.optional(v.number()),
"discountAmount": v.optional(v.number()),
"total": v.number(),
"currency": v.string(),
"cancellationPolicy": v.string(),
"termsVersion": v.string(),
"termsAlreadyAccepted": v.boolean(),
"unpaidHoldMinutes": v.number(),
"holdExpiresAt": v.union(v.null(), v.number()),
"coupon": v.optional(chatCouponValidator),
"property": v.string(),
"checkIn": v.string(),
"checkOut": v.string(),
"guests": v.number(),
"nights": v.number(),
}));

export const bookingsConfirmProposalResult = v.union(v.object({
"needsReview": v.literal(false),
"alreadyConfirmed": v.boolean(),
"coupon": v.optional(chatCouponValidator),
"bookingId": v.id("bookings"),
"accessToken": v.string(),
"confirmationCode": v.string(),
"property": v.string(),
"checkIn": v.string(),
"checkOut": v.string(),
"guests": v.number(),
"nights": v.number(),
"total": v.number(),
"currency": v.string(),
"paymentStatus": v.union(v.literal("pending"), v.literal("paid"), v.literal("failed"), v.literal("refunded")),
"quote": v.optional(v.null()),
}), v.object({
"needsReview": v.literal(true),
"policyChanged": v.boolean(),
"quote": v.object({
"currency": v.string(),
"coupon": v.optional(chatCouponValidator),
"confirmToken": v.string(),
"expiresAt": v.number(),
"property": v.string(),
"checkIn": v.string(),
"checkOut": v.string(),
"nights": v.number(),
"guests": v.number(),
"guestName": v.string(),
"guestPhone": v.string(),
"total": v.number(),
"subtotal": v.number(),
"discountAmount": v.number(),
"cancellationPolicy": v.union(v.string(), v.null()),
"unpaidHoldMinutes": v.number(),
}),
}));

export const availabilityStatus = v.union(v.literal('available'), v.literal('booked'), v.literal('blocked'));

export const availabilityGetBlockedDatesResult = v.array(v.string());

export const availabilityGetBlockedDatesByPropertyResult = v.record(v.string(), v.array(v.string()));

export const availabilityIsAvailableResult = v.boolean();

export const stripeCreateCheckoutResult = v.object({
"url": v.string(),
});

export const registrationRevealPurpose = v.union(v.literal("verify_original"), v.literal("correct_number"));

export const confirmationRecipient = v.union(v.literal('guest'), v.literal('owner'));
export const confirmationDetails = {
    guestName: v.string(), guestEmail: v.string(), propertyName: v.string(), checkIn: v.string(), checkOut: v.string(),
    nights: v.number(), guests: v.number(), total: v.number(), currency: v.string(),
};
