// Backend marketing interface: actual plain helpers, never registrations.
export { requireEditableDraft } from './accessPolicy';
export { resolveMarketingAttribution } from './attribution';
export { couponForNewUse, couponUnavailable, couponVersion, holdCouponRedemption, syncCouponRedemption, quoteCouponBooking, repriceCouponBooking, consumeOrderCoupon, syncOrderCouponRedemption, type HoldInput } from './couponRedemptions';
export { applyAffiliatePayout, captureAffiliateSnapshot, creditMoney, appendCreditChange, snapshotRefers, syncAffiliateCredit, type AffiliateSnapshot } from './affiliateCredits';
export { readMarketingReport, reportSpend } from './reportRead';
export { programmeAt, programmeVersion } from './private/programme';
export { assertInviteUse, promotionCode, resolveCouponCode, syncInviteCoupons, type CouponSurface, type InviteItemLine, type ResolvedCoupon } from './inviteCoupons';
export { capturedInvite, inviteProblem, type InviteGuest } from './inviteRules';
