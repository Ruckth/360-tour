import { v } from 'convex/values';
import { friendOfferView } from '../shared/inviteOffers';
import { programmeSettingsValidator } from '../shared/referralProgram';
import { couponProblemValidator } from '../shared/stayRange';

// Published no-login response contracts. Fields are selected by each owning endpoint.
export const accessCurrentResult = v.union(v.object({
"email": v.string(),
"role": v.literal("admin"),
"capabilities": v.object({
"view": v.boolean(),
"sales": v.boolean(),
"draft": v.boolean(),
"publish": v.boolean(),
"spend": v.boolean(),
"partners": v.boolean(),
"reviewCredits": v.boolean(),
"manageAccess": v.boolean(),
"serviceFinance": v.boolean(),
"programme": v.boolean(),
"payouts": v.boolean(),
}),
"pendingInvitation": v.null(),
}), v.object({
"email": v.union(v.null(), v.string()),
"role": v.union(v.null(), v.literal("manager"), v.literal("marketer"), v.literal("finance"), v.literal("viewer")),
"personal": v.optional(v.literal(false)),
"capabilities": v.object({
"view": v.boolean(),
"sales": v.boolean(),
"draft": v.boolean(),
"publish": v.boolean(),
"spend": v.boolean(),
"partners": v.boolean(),
"reviewCredits": v.boolean(),
"manageAccess": v.boolean(),
"serviceFinance": v.boolean(),
"programme": v.boolean(),
"payouts": v.boolean(),
}),
"pendingInvitation": v.union(v.null(), v.object({
"expiresAt": v.number(),
"role": v.union(v.literal("manager"), v.literal("marketer"), v.literal("finance"), v.literal("viewer")),
})),
}));

export const publicResolveLinkResult = v.union(v.null(), v.object({
"path": v.string(),
"status": v.union(v.literal("active"), v.literal("archived"), v.literal("paused")),
"offerRemoved": v.boolean(),
"couponCode": v.optional(v.string()),
}));

export const publicRecordOpenResult = v.null();

export const publicStartSessionResult = v.object({
"visitorKey": v.string(),
"sessionId": v.union(v.null(), v.id("marketingSessions")),
});

export const publicPreviewCouponResult = v.object({
"subtotal": v.number(),
"applied": v.union(v.literal("coupon"), v.literal("direct"), v.literal("none")),
"couponStatus": v.union(v.literal("applied"), v.literal("coupon_worse"), v.literal("invalid"), v.literal("none")),
"problem": v.optional(couponProblemValidator),
"directDiscount": v.number(),
"couponDiscount": v.number(),
"capped": v.boolean(),
"discount": v.number(),
"total": v.number(),
"allocation": v.array(v.object({
"lineId": v.string(),
"discount": v.number(),
})),
});

export const reportNoteCouponRefusalResult = v.null();

// Guest invites. The friend sees the inviter's first name and the offers, nothing else.
// The friend keeps the invite for `bookWithinDays` days; `channels` are the share buttons in force.
export const publicResolveInviteResult = v.union(v.null(), v.object({
"firstName": v.string(),
"offers": v.array(friendOfferView),
"bookWithinDays": v.number(),
"channels": programmeSettingsValidator.fields.invites.fields.channels,
}));

export const publicRecordInviteOpenResult = v.null();
