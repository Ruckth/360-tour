import { v } from 'convex/values';
import { messageLanguage } from '../shared/guestProfileOptions';
import { intakeAnswersValidator } from '../shared/intakeRules';
import { payPlanValidator } from '../shared/payPlan';
import { rangedPriceValidator } from '../shared/rangedPrice';
import { serviceRangeAcceptedValidator, serviceRangeFinalValidator, serviceRangeOfferValidator } from '../shared/serviceRange';

export const serviceOption = v.object({
  durationMin: v.number(),
  price: v.number(),
  rangedPrice: v.optional(rangedPriceValidator),
});
export const serviceOptionArgs = {
  durationMin: v.optional(v.number()),
  price: v.optional(v.number()),
  rangedPrice: v.optional(v.union(rangedPriceValidator, v.null())),
  options: v.optional(v.array(serviceOption)),
  defaultDurationMin: v.optional(v.number()),
};

/** What staff enter for one person's appointment, beside its start: alone (createAppointment) or with others (bookTogether). */
export const deskAppointmentFields = {
  serviceId: v.id('services'), durationMin: v.optional(v.number()),
  addOnIds: v.optional(v.array(v.id('serviceAddOns'))), expectedAddOns: v.optional(v.object({ minutes: v.number(), price: v.number() })),
  staffId: v.optional(v.id('staff')), guestName: v.string(), guestPhone: v.string(), guestEmail: v.optional(v.string()),
  /** The therapist the guest asked for; left out, that isn't known. */
  askedStaffId: v.optional(v.id('staff')),
  /** The language to write to the guest in. */
  guestLocale: v.optional(messageLanguage),
  notes: v.optional(v.string()), payPlan: v.optional(payPlanValidator),
  expectedPrice: v.optional(v.number()), expectedRange: v.optional(v.union(rangedPriceValidator, v.null())),
  intakeRevision: v.optional(v.string()), intakeAnswers: v.optional(intakeAnswersValidator),
  bookingId: v.optional(v.id('bookings')), rebookedFromId: v.optional(v.id('appointments')),
};

/** The one other booking that goes to this therapist at its own time, in the same save, so there is a place. */
export const roomValidator = v.object({ appointmentId: v.id('appointments'), expectedRevision: v.number(), staffId: v.id('staff') });

export const publicServiceFields = {
"imageUrl": v.optional(v.string()),
"slug": v.string(),
"name": v.string(),
"description": v.string(),
"category": v.string(),
"durationMin": v.number(),
"price": v.number(),
"rangedPrice": v.optional(rangedPriceValidator),
"options": v.array(serviceOption),
"currency": v.string(),
};
const publicService = v.object(publicServiceFields);

// Published no-login response contracts. Fields are selected by each owning endpoint.
export const publicServicesCategoriesResult = v.object({
"categories": v.array(v.object({
"name": v.string(),
"imageUrl": v.optional(v.string()),
})),
"nextCategory": v.union(v.null(), v.string()),
});

export const publicServicesListResult = v.object({
"page": v.array(publicService),
"isDone": v.boolean(),
"continueCursor": v.string(),
"splitCursor": v.optional(v.union(v.null(), v.string())),
"pageStatus": v.optional(v.union(v.null(), v.literal("SplitRecommended"), v.literal("SplitRequired"))),
});

export const publicServicesGetBySlugResult = v.union(v.null(), publicService);

export const appointmentPayStateValidator = v.union(
  v.literal('deposit_payable'),
  v.literal('awaiting_final_price'),
  v.literal('balance_payable'),
  v.literal('settled'),
  v.literal('refunded'),
  v.literal('expired'),
  v.literal('closed'),
  v.literal('not_payable'),
);

export const publicAppointmentPayResult = v.union(
  v.null(),
  v.object({
    _id: v.id('appointments'),
    confirmationCode: v.string(),
    serviceName: v.string(),
    durationMin: v.number(),
    start: v.number(),
    end: v.number(),
    currency: v.string(),
    status: v.union(
      v.literal('booked'),
      v.literal('arrived'),
      v.literal('in_service'),
      v.literal('completed'),
      v.literal('cancelled'),
      v.literal('no_show'),
    ),
    paymentStatus: v.union(v.literal('unpaid'), v.literal('paid'), v.literal('refunded')),
    payState: appointmentPayStateValidator,
    /** Card is the only way to pay an appointment online; without it the guest contacts the resort. */
    cardOffered: v.boolean(),
    revision: v.number(),
    offer: v.optional(serviceRangeOfferValidator),
    offerChanged: v.boolean(),
    latestCheckoutKind: v.optional(v.union(v.literal('deposit'), v.literal('balance'))),
    rangeReview: v.optional(serviceRangeAcceptedValidator),
    rangeFinal: v.optional(serviceRangeFinalValidator),
    finalTotal: v.optional(v.number()),
    holdExpiresAt: v.optional(v.number()),
    receiptNumber: v.optional(v.string()),
    money: v.object({
      gross: v.number(),
      refunded: v.number(),
      net: v.number(),
      owed: v.number(),
      depositDue: v.number(),
      surplus: v.number(),
    }),
    payments: v.array(v.object({
      amount: v.number(),
      currency: v.string(),
      kind: v.string(),
      method: v.string(),
      effectiveAt: v.number(),
    })),
    refunds: v.array(v.object({
      amount: v.number(),
      currency: v.string(),
      method: v.string(),
      reason: v.string(),
      status: v.string(),
      effectiveAt: v.number(),
    })),
  }),
);

export const serviceStripeCheckoutResult = v.object({ url: v.string() });
