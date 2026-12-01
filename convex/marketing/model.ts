// Backend marketing interface: actual plain helpers, never registrations.
export { isSeparateMarketingAccount, retireOwnerMarketingGrants, marketingAccessForIdentity, marketingInvitationExpiry, marketingInvitationExpired, requireEditableDraft } from './accessPolicy';
export { resolveMarketingAttribution } from './attribution';
export { admitsNewUses, couponForNewUse, couponUnavailable, couponVersion, holdCouponRedemption, syncCouponRedemption, quoteCouponBooking, repriceCouponBooking, consumeOrderCoupon, syncOrderCouponRedemption, type HoldInput } from './couponRedemptions';
export { applyAffiliatePayout, captureAffiliateSnapshot, creditMoney, appendCreditChange, syncAffiliateCredit, type AffiliateSnapshot } from './affiliateCredits';
export { readMarketingReport, reportSpend } from './reportRead';
