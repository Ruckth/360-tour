// Backend marketing interface: actual plain helpers, never registrations.
export { resolveMarketingAttribution } from './attribution';
export { couponForNewUse, couponUnavailable, couponVersion, holdCouponRedemption, syncCouponRedemption, quoteCouponBooking, repriceCouponBooking, restoreCouponBooking, consumeOrderCoupon, syncOrderCouponRedemption } from './couponRedemptions';
export { applyAffiliatePayout, captureAffiliateSnapshot, snapshotRefers, syncAffiliateCredit } from './affiliateCredits';
export { assertInviteUse, promotionCode, resolveCouponCode } from './inviteCoupons';
export { capturedInvite, inviteProblem } from './inviteRules';
export { reportHealth } from './private/reportHealth';
export { runToPay } from './private/statementModel';
export { visitRecognizedRevenue } from './private/profitRows';
export { profitReceiptReader } from './private/profitReceipt';
export { resortDay } from './private/daySums';
