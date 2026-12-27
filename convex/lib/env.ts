// The only place backend code reads process.env (lint: architecture/ownership, rule `env`).
// Values are read on each call, so a changed Convex variable applies without a redeploy.

/** Every variable the backend reads by name. */
export type EnvName =
  | 'AI_API_BASE_URL' | 'AI_API_KEY' | 'AI_COMPLEX_MODEL' | 'AI_GUEST_MODEL' | 'AI_SIMPLE_MODEL' | 'AI_STAFF_MODEL'
  | 'ANTHROPIC_API_KEY' | 'ANTHROPIC_BASE_URL'
  | 'EMAIL_FROM' | 'OWNER_NOTIFICATION_EMAIL' | 'RESEND_API_KEY'
  | 'LINE_CHANNEL_ACCESS_TOKENS' | 'LINE_CHANNEL_DESTINATION' | 'LINE_CHANNEL_SECRETS' | 'STAFF_LINE_USER_ID'
  | 'MESSAGING_IMAGE_SECRET' | 'META_APP_ID' | 'META_APP_SECRET' | 'WHATSAPP_APP_SECRET' | 'WHATSAPP_GRAPH_API_VERSION'
  | 'SMS_HELP_CONTACT' | 'TWILIO_ACCOUNT_SID' | 'TWILIO_AUTH_TOKEN'
  | 'NEXT_PUBLIC_SITE_URL' | 'SITE_URL' | 'QUIET_MS' | 'LATE_REGENERATE'
  | 'R2_ACCESS_KEY_ID' | 'R2_ENDPOINT' | 'R2_PROPERTY_UPLOADS' | 'R2_PUBLIC_BASE_URL' | 'R2_PUBLIC_BUCKET' | 'R2_SECRET_ACCESS_KEY' | 'R2_STAGING_BUCKET'
  | 'START_VILLA_INVALIDATION_BYPASS_TOKEN' | 'START_VILLA_INVALIDATION_ORIGIN' | 'START_VILLA_INVALIDATION_SECRET'
  | 'STRIPE_SECRET_KEY' | 'STRIPE_WEBHOOK_SECRET'
  | 'TRIP_RECOVERY_HASH_SECRET';

export function readEnv(name: EnvName): string | undefined {
  return process.env[name];
}

/**
 * The key one use of the AI needs. Claude answers a use only when that use's own model setting names a Claude model;
 * a stored Claude key alone changes nothing.
 */
export function aiKeyName(use: 'guest' | 'staff'): 'ANTHROPIC_API_KEY' | 'AI_API_KEY' {
  const model = readEnv(use === 'guest' ? 'AI_GUEST_MODEL' : 'AI_STAFF_MODEL')?.trim();
  return model?.startsWith('claude-') ? 'ANTHROPIC_API_KEY' : 'AI_API_KEY';
}

/** Per-channel variables: `<CHANNEL>_APP_SECRET`, `<CHANNEL>_GRAPH_API_VERSION` and `<CHANNEL>_VERIFY_TOKEN`. */
export function channelEnv(channel: 'line' | 'facebook' | 'instagram' | 'whatsapp', key: 'APP_SECRET' | 'GRAPH_API_VERSION' | 'VERIFY_TOKEN'): string | undefined {
  return process.env[`${channel.toUpperCase()}_${key}`];
}

/**
 * The whole environment, for the messaging helpers that resolve per-account names themselves
 * (LINE and Meta accounts, Twilio senders, Resend addresses). They take it as a parameter so tests can pass their own.
 */
export function runtimeEnv(): Record<string, string | undefined> {
  return process.env;
}

/** Rollout and operations switches. Each keeps the exact value its old read compared with. */
export const flags = {
  /** Maintenance pause for wipe days: every public endpoint refuses while it is '1'. */
  maintenancePaused: () => process.env.ARCH_RESET_PAUSED === '1',
  guestTripView: () => process.env.GUEST_TRIP_VIEW_ENABLED === 'true',
  guestReceiptLinks: () => process.env.GUEST_RECEIPT_LINKS_ENABLED === 'true',
  emailChannelInbound: () => process.env.EMAIL_CHANNEL_INBOUND_ENABLED === '1',
  /** Ask AI chat box and AI turns; on only when '1'. Off hides the chat and refuses turns; the Tasks menu keeps working. */
  askAiChat: () => process.env.ASK_AI_ENABLED === '1',
  smsChannelReply: () => process.env.SMS_CHANNEL_REPLY_ENABLED === '1',
  smsChannelInbound: () => process.env.SMS_CHANNEL_INBOUND_ENABLED === '1',
  /** P2-5 messaging retention purges; on unless set to off, 0 or false (any case, surrounding spaces ignored). */
  messagingRetention: () => !['off', '0', 'false'].includes(process.env.MESSAGING_RETENTION?.trim().toLowerCase() ?? ''),
  /** The AI drafts its reply while a social line waits for more (messaging/earlyDraft); on unless set to off, 0 or false. Nothing waits with `QUIET_MS=0`, so it is off then too. */
  earlyDraft: () => !['off', '0', 'false'].includes(process.env.EARLY_DRAFT?.trim().toLowerCase() ?? ''),
  /** Programme settings, commission, stages and the referral ledger. Off = today's manual review only. */
  affiliateProgramme: () => process.env.AFFILIATE_PROGRAMME_ENABLED === 'true',
  /** Partner sign-in, invite links and the /partners portal. Off unless 'true'. */
  partnerPortal: () => process.env.PARTNER_PORTAL_ENABLED === 'true',
  /** Guest invite codes, `/i/` links and friend offers on the coupon path. Off = today's coupons. */
  guestInvites: () => process.env.GUEST_INVITES_ENABLED === 'true',
  /** Withholding tax on partner statements and 50 ทวิ certificates. Off = no tax lines. */
  affiliateWithholding: () => process.env.AFFILIATE_WITHHOLDING_ENABLED === 'true',
  /** Customer visit page (convex/visits). Off = today's customer pages, and every new endpoint refuses. */
  customerVisit: () => process.env.CUSTOMER_VISIT_ENABLED === 'true',
  /** Saving health results and answers; needs the visit page on too (auth/model requireCustomerFeature). */
  healthRecords: () => process.env.HEALTH_RECORDS_ENABLED === 'true',
  /** Tax invoices, invoices and credit notes; needs the visit page on too. Off = receipts say they are not a tax invoice. */
  taxDocuments: () => process.env.TAX_DOCUMENTS_ENABLED === 'true',
  /** Erasing a customer for good (visits/erasure). Off = not offered and not started; one already begun can still be read and finished. */
  customerErase: () => process.env.CUSTOMER_ERASE_ENABLED === 'true',
  /** The How to buttons, the guides' own pages and Ask AI's guide tool; on unless set to off, 0 or false. Off hides all of them at once. */
  howToGuides: () => !['off', '0', 'false'].includes(process.env.HOW_TO_GUIDES?.trim().toLowerCase() ?? ''),
  staffPay: () => process.env.STAFF_PAY_ENABLED === 'true',
};
