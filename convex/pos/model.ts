// POS model interface. Implementations stay private; endpoints are never re-exported.
export { orderLineLinks, sourceLineLinks, activeSourceLink } from './private/lineLinks';
export { appointmentStockBranch, isOpenOrder, isSettledOrder, paidReceiptNumber, nextCounter, insertOrder, ensureLinkedOrder, orderDeleteBlocker, deletePlaceholderOrders, assertNotOnOpenOrder, activeOrderFor, openOrderCharging } from './private/orderLinks';
export { assertDeskStayReleased, stayCollectionPanel, reserveDirectStayCollection } from './private/directPanels';
export { assertCashierDiscount, canAccessCheckoutOrderBranch, canReadCheckoutOrder, requireCashierAction } from './private/checkoutAccess';
export { orderPaymentRecord, receiptPaidBy } from './private/orderLifecycle';
// W1b-1: one payment claim per bill (a leaf). Admission and finishPaidOrder stay POS-private: exporting
// them here would make import cycles through bookings and services; POS endpoints import them directly.
export { assertNoOnlinePayment, paymentLocked } from './private/orderPaymentClaim';
export { assertExistingMoneyFlow } from './private/returnGuards';
export {
  ensurePaymentTill, findDevicePaymentTill, findPaymentTill, openPaymentAttempts, patchPaymentTill,
  paymentTillLabel, paymentTillsAtRevision, readPaymentOrder, retirePaymentTill, tillHasDirectPanels, validPaymentDeviceKey,
} from './private/tillPayments';
export {
  DIRECT_PANEL_STALE_MS, assertInstruction, closeSettledDirectPanel, deleteDirectPanel, directInstructionArgs, directPanelPage,
  directPanelSettled, directPanelsHold, directPanelTill, findDirectPanel, matchesInstruction, orderDirectPanels, ownsPanel, panelInstanceId, panelOwner, panelRevision,
  linkReceipt, patchDirectPanel, readDirectPanels, receiptRecordsPanel, receiptUsed, registerDirectPanel, settlingPanel, type DirectInstruction, type DirectPanel,
} from './private/directPanels';
// The frozen copies behind every receipt and refund paper. Call them in the mutation that records the money, after its own writes.
export { keepEntryCorrection, keepStayPayment, keepStayRefund, keepVisitPayment, keepVisitRefund } from './private/paperSnapshots';
export { profitFees } from './private/profitFees';
export { profitReceiptReader } from './private/profitReceipt';
export { assertCustomerCanLink, canSeeCustomerStays, canSeeCustomerTags, cappedPage, pageSize, requireCustomerSection, withoutStayCounts, withoutTagNames } from './private/customerAccess';
export { hasOwnList, openCustomerSection, withoutMergeDetails } from './private/customerAccess';
export { erasingProfiles, exactCustomer, hasVisitToday, madeToday, onlyToday, openCustomer, reachesContact, reachReader, refuseCustomer, reachesStay, requireMoveWithinReach, requireReach, requireVisitReach, staysWithoutErasing, todayCustomers, visitTodayUntil, withinReach, withoutErasing } from './private/customerScope';
export { customerTiers, markBookingPayersStale, markCustomerValueStale, markOrderValueStale } from './private/customerValueQueue';
export { markChaseStale, markOrderChaseStale } from './private/customerChaseQueue';
export { schedulePointsSource } from './private/loyaltyQueue';
export { serviceAttendeeForTurn, confirmServiceAttendee } from './private/guestIdentity';
export { saleCompletion } from './private/saleCompletion';
export { issueReferralCredit, revokeReferralCredit, REFERRAL_CREDIT_LABEL } from './private/referralCredit';
export { guestOwnerIds, linkedGuest } from './private/guestSession';
export { activeMemberships } from './private/membershipStanding';
// One customer with every profile merged into them, for records that keep the id they were written with.
export { CUSTOMER_ID_LIMIT, customerIdSet, customerProfiles } from './private/customerIds';
export { billsOwedBy } from './private/billOwners';
export { unlinkTag } from './private/customerTagModel';
export { usableGrants, usableSessions } from './private/usableSessions';
/** Guest-stated stay preferences; the caller has checked the person may see this customer. */
export { readPreferences } from './private/guestPreferences';
// The one write of a new profile and of a profile edit; callers check permission first.
export { createCustomerRecord, updateCustomerRecord } from './private/customerWrites';
export { cleanCustomer } from './private/customerInput';
