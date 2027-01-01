/** Bookings-owned plain helpers; no RPC registrations. */
export { type BookingSource, type StayInput, type BookingInput, PROPERTY_UNAVAILABLE, assertBookableProperty, loadProperty, assertStayFree, assertStayDates, assertCapacity, cleanGuestDetails, guestLookupFields, quoteBookableStay, createBookingRecord } from './private/bookingWrites';
export { type RefundInput, MAX_STAY_ROWS, NOTHING_TO_REFUND, refundReplay, orderStayCharge, orderStayPayment, recordStayRefund, type CancelInput, cancelStayRecord, paymentCancelBlocker, paymentAmendBlocker, stayFinancials, stayPaymentReversalPatch } from './private/stayCorrections';
export { bookingsByPhone } from './private/bookingPhone';
export { arrivingStays } from './private/arrivals';
export { staysByWay } from './private/bookedThrough';
export { OVERLAP_SCAN_LIMIT, MAX_ROWS_PER_NIGHT, STAY_TAKEN_ERROR, STAY_BLOCKED_ERROR, OVERLAP_INCOMPLETE_ERROR, NIGHT_ROWS_ERROR, scanOverlappingBookings, scanOverlappingDateBlocks, findOverlappingBookings, assertNoBookingOverlap, findBlockingNight, nightRows, itselfElsewhere } from './private/stayOverlap';
export { blocksNewBookings, staysOverlap } from '../shared/overlap';
export { blockBookingDates, releaseBookingDates, writeDateBlockRows, releaseDateBlockRows } from './private/availabilityWrites';
export { activeGuestCoupon, assertGuestSuppliedCoupon, quoteChatStay, couponSnapshotIdentity } from './private/chatCoupon';
export { isDocumentedLiveRefund, type StayPaymentInput, recordStayPayment, markBookingPaid, queueBookingEmails, queueCancellationEmail, SEARCH_SCAN_LIMIT, toAdminBooking, type AdminBooking, MAX_CALENDAR_DAYS, MAX_CALENDAR_VILLAS, MAX_GUEST_SUGGESTIONS, type GuestSuggestion, priceOverrideInput, refundInput, loadBooking, confirmStay, archivedVillaPolicy, cleanPriceOverride, assertBookingEditable, planBookingEditPricing, assertReviewedPrice, deleteBlocker, recordsBlocker, deleteBookingRecord, DAY_MS, CLEANUP_SCAN_LIMIT, MAX_BATCH_DELETE, dateBlockArgs, MAX_BLOCKED_NIGHTS_PER_CALL, dateBlockSnapshot, assertDateBlockUnchanged, blockReason, validateDateBlock, stayAttachProblem } from './private/stays';
// The notifications engine's messages: the look and facts of guest emails, one My trip link per message, and the outbox.
export { renderEmail, stayDate, stayEmailParts, bookingEmailParts, formatMoney, fill, type EmailBlock, type EmailParts, type StayFacts } from './private/guestEmailLayout';
export { GUEST_EMAIL_COPY } from './private/guestEmailCopy';
export { stayEmailFacts, stayPayUrl } from './private/stayEmailFacts';
export { queueNotificationEmail } from './private/deliveryJobs';
export { emailStayEvent, markLifecycleEmail, queueOwnerNotice } from './private/confirmationDelivery';
export { guestSiteBase, tripLinkUrl } from './private/tripDelivery';
export { bookingSnapshot, appendBookingHistory, writeBooking } from './private/money';
export { recordStayStatusChange } from './private/stayStatus';
export type { ChatCouponSnapshot } from '../shared/chatCouponTypes';
export { readChatLinkedStay } from './private/chatLinkedStay';
export { TRIP_RECEIPT_DAYS, isForContact, issueTripLink, tripLinkStands, withdrawTripLink } from './private/tripAccess';
export { stayByCapability, type GuestCapability } from './private/guestCapability';
export { applyGuestRule, customerWhenReopened, moveGuestLinks, staffLinkGuest } from './private/guestLinks';
export {
  settleStayTransferCheck, transferSetup, type TransferSettlementInput,
  // W1b-2: a guest's bill paid by transfer (the order obligation on the same staff-confirmed rail).
  cancelUnsentOrderTransferCheck, completeOrderTransferSettlement, guestCheckView, MAX_ORDER_TRANSFER_MINOR, prepareOrderTransferSettlement, reserveOrderTransferCheck, submitOrderTransferCheck,
  transferPhone, transferSubjectOf, type PreparedOrderTransfer,
} from './private/transferCheck';
// W1b-2: the gateway contract, its registry (Stripe now) and the shared webhook step.
export {
  attemptRefOf, capabilityOf, gatewayFor, providerRefOf, type AttemptRef, type CancelOutcome, type Capabilities, type CaptureRef, type CreateOutcome,
  type FrozenCreateInput, type GatewayIdentity, type GatewayMode, type GuestPaymentGateway, type LookupOutcome, type PayMethod, type Presentation,
  type ProviderRef, type ProviderStatus, type RefundOp, type RefundOutcome, type SettlementLine, type VerifiedWebhook,
} from './payments/gateway';
export { STRIPE_IDEMPOTENCY_WINDOW_MS, validStripeSignature } from './payments/stripeGateway';
export { handleStripeWebhook } from './payments/stripeWebhook';
export { handleIcalExport } from './calendar/icalExport';
export {
  STRIPE_API_VERSION, cardOfferedTo, cardReadiness, currentCardProof, guestStripeKey, onLiveSite, stripeTestMode,
  checkPromptPayEventVersion, currentPromptPayProof, embeddedPromptPayReadiness, notePromptPayProof, promptPayReadiness,
  recordEmbeddedPromptPayProof, stripeConfigKey, type PromptPayReadiness,
} from './payments/config';
export { latestRefunds } from './private/stripeHostedEvents';
export { stayRegisterState } from './private/guestRegister';
/** What a stay still owes, villa and spa: the one "Balance due". */
export { stayDue } from './private/stayDue';
export { MAX_STAY_APPOINTMENTS, readStayAppointments } from './private/stayAppointments';
export { staysCovering } from './private/stayFinder';
