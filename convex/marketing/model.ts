// Backend marketing interface: actual plain helpers, never registrations.
export { resolveMarketingAttribution } from './attribution';
export { couponForNewUse, couponUnavailable, couponVersion, holdCouponRedemption, syncCouponRedemption, quoteCouponBooking, repriceCouponBooking, consumeOrderCoupon, syncOrderCouponRedemption } from './couponRedemptions';
export { applyAffiliatePayout, captureAffiliateSnapshot, snapshotRefers, syncAffiliateCredit } from './affiliateCredits';
export { assertInviteUse, promotionCode, resolveCouponCode } from './inviteCoupons';
export { capturedInvite, inviteProblem } from './inviteRules';
// Ask AI marketing cards (concierge/staffTasks/tasks): the screens' own writes and checks, for a resolved actor.
export { type MarketingActor } from './accessPolicy';
export { currentRules, getOrThrow as getMarketingRecord, normalizeRuleTargets, slugCheck, validateLinkDestination, validatedCouponCode, validateRules } from './catalogModel';
export { changeCouponEndFor, planCouponEnd } from './commands/changeCouponEnd';
export { requireFreeCouponCode, saveCouponFor } from './commands/saveCoupon';
export { setCouponStatusFor } from './commands/setCouponStatus';
export { saveLinkFor } from './commands/saveLink';
export { linkBackToDraft, setLinkStatusFor } from './commands/setLinkStatus';
export { deleteSpendEntry, saveSpendEntry } from './spendEntries';
export { UNDO_TO_DRAFT_MS } from './undoToDraft';
