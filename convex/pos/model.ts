// POS model interface. Implementations stay private; endpoints are never re-exported.
export { orderLineLinks, sourceLineLinks, activeSourceLink } from './private/lineLinks';
export { appointmentStockBranch, paidReceiptNumber, insertOrder, ensureLinkedOrder, orderDeleteBlocker, deletePlaceholderOrders, assertNotOnOpenOrder, activeOrderFor, billPlaces, dropSourceRow, isOpenOrder, putBackOnBill, openVisitCharging, openOrderCharging } from './private/orderLinks';
export { assertDeskStayReleased } from './private/deskStays';
export { canAccessCheckoutOrderBranch, canReadCheckoutOrder } from './private/checkoutAccess';
export { draftExemptVariants, liveFees, readOrderProjection, receiptPaidBy, receiptWaysBack, type DraftVat, type PackageVat } from './private/orderLifecycle';
export { paymentLocked } from './private/orderPaymentClaim';
// W1b-1: one payment claim per bill (a leaf). Admission and finishPaidOrder stay POS-private: exporting
// them here would make import cycles through bookings and services; POS endpoints import them directly.
export { assertExistingMoneyFlow, usesReturnItems } from './private/returnGuards';
export { visitSession } from './private/sessionDesk';
export {
  ensurePaymentTill, findDevicePaymentTill, findPaymentTill, openPaymentAttempts,
  paymentTillLabel, paymentTills, retirePaymentTill, validPaymentDeviceKey,
} from './private/tillPayments';
// The frozen copies behind every receipt and refund paper. Call them in the mutation that records the money, after its own writes.
export { keepEntryCorrection, keepStayPayment, keepStayRefund, keepVisitPayment, keepVisitRefund } from './private/paperSnapshots';
export { assertCustomerCanLink, canSeeCustomerStays, canSeeCustomerTags, cappedPage, pageSize, requireCustomerSection, withoutStayCounts, withoutTagNames } from './private/customerAccess';
export { hasOwnList, withoutContacts, withoutMergeDetails } from './private/customerAccess';
export { erasingProfiles, exactCustomer, hasVisitToday, madeToday, onlyToday, openCustomer, reachesContact, reachReader, refuseCustomer, reachesStay, seesContacts, requireMoveWithinReach, requireReach, requireVisitReach, staysWithoutErasing, todayCustomers, visitTodayUntil, withoutErasing } from './private/customerScope';
export { customerTiers, markBookingPayersStale, markCustomerValueStale, markOrderValueStale } from './private/customerValueQueue';
export { markChaseStale } from './private/customerChaseQueue';
export { schedulePointsSource } from './private/loyaltyQueue';
export { serviceAttendeeForTurn, confirmServiceAttendee } from './private/guestIdentity';
export { saleCompletion } from './private/saleCompletion';
export { issueReferralCredit, revokeReferralCredit } from './private/referralCredit';
export { guestOwnerIds, linkedGuest } from './private/guestSession';
export { activeMemberships } from './private/membershipStanding';
export { stayMember } from './private/stayMember';
export { villaDue, visitDue } from './private/sourceDue';
export { goodsOf, openStayExtras, stayBills, stayExtraRows, type StayBills, type StayGoods } from './private/stayExtras';
// One customer with every profile merged into them, for records that keep the id they were written with.
export { CUSTOMER_ID_LIMIT, customerIdSet, customerProfiles, keptProfile, samePerson } from './private/customerIds';
export { billsOwedBy } from './private/billOwners';
export { unlinkTag } from './private/customerTagModel';
export { usableGrants, usableSessions } from './private/usableSessions';
export { findToChoose } from './private/customerFind';
/** Guest-stated stay preferences; the caller has checked the person may see this customer. */
export { readPreferences } from './private/guestPreferences';
// The one write of a new profile and of a profile edit; callers check permission first.
export { createCustomerRecord, updateCustomerRecord } from './private/customerWrites';
export { cleanCustomer } from './private/customerInput';
export { daysWithoutCount, papersMissing, unpaidBills } from './private/monthEnd';
