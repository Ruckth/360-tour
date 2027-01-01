import { ConvexError, v } from 'convex/values';
import type { QueryCtx } from '../_generated/server';
import { publicQuery, staffMutation, staffQuery } from '../auth/model';
import { cardReadiness, currentCardProof, currentPromptPayProof, embeddedPromptPayReadiness, guestStripeKey, onLiveSite, promptPayReadiness, stripeTestMode, transferSetup } from '../bookings/model';
import { PROMPTPAY_MIN_STAY_HOLD_MINUTES } from '../shared/siteSettings';
import { normalizeEmail } from '../shared/validation';
import { getEffectiveSettings, getSiteSettingsRow, readGuestPayments, resolveGuestPayments, TRANSFER_CHECK_HOURS, type TransferAccount } from './model';
import { appendRecordHistory } from '../audit/model';
import { scheduleContactPagesInvalidation } from '../catalog/model';

/**
 * W1a: how guests pay. The owner keeps the resort's bank account here and turns each new way to pay
 * on. Every switch is off until saved on: missing configuration offers nothing new. Saving an account
 * never turns transfer on by itself, and turning a switch off stops new attempts only; checks already
 * waiting still finish (bookings/transferChecks.ts). The plain readers live in settings/model.ts.
 */

const TEST_KEY_REFUSED = 'Stripe is in test mode, so guests on the live site cannot pay with it. Connect the live Stripe account first.';

const TAX_ID = /^\d{13}$/;

/** A Thai 13-digit tax or citizen ID with a valid check digit. */
export function validThaiTaxId(value: string) {
  if (!TAX_ID.test(value)) return false;
  const digits = [...value].map(Number);
  const sum = digits.slice(0, 12).reduce((total, digit, index) => total + digit * (13 - index), 0);
  return (11 - (sum % 11)) % 10 === digits[12];
}

function cleanText(value: string, label: string, max: number) {
  const text = value.trim().replace(/\s+/g, ' ');
  if (text.length < 2 || text.length > max) throw new ConvexError(`${label} must be 2–${max} characters.`);
  return text;
}

/** Bank, account name and number as guests will copy them; the PromptPay ID is digits only. */
export function cleanTransferAccount(input: { bankName: string; accountName: string; accountNumber: string; promptPayId?: string }) {
  const accountNumber = input.accountNumber.trim().replace(/\s+/g, ' ');
  const digits = accountNumber.replace(/\D/g, '');
  if (!/^[\d\s-]+$/.test(accountNumber) || digits.length < 6 || digits.length > 20) {
    throw new ConvexError('Enter the account number as 6–20 digits (dashes and spaces are allowed).');
  }
  const promptPayId = input.promptPayId?.replace(/[\s-]/g, '') || undefined;
  if (promptPayId !== undefined && !validThaiTaxId(promptPayId)) {
    throw new ConvexError('Enter the company tax ID registered for PromptPay (13 digits), or leave it empty.');
  }
  return {
    bankName: cleanText(input.bankName, 'Bank name', 80),
    accountName: cleanText(input.accountName, 'Account name', 120),
    accountNumber,
    ...(promptPayId ? { promptPayId } : {}),
  };
}

function sameAccount(a: Omit<TransferAccount, 'version'>, b: TransferAccount | null) {
  return !!b && a.bankName === b.bankName && a.accountName === b.accountName && a.accountNumber === b.accountNumber && a.promptPayId === b.promptPayId;
}

/**
 * The owner's view: saved settings plus what guests can actually use now, per way to pay. Transfer
 * reads as `on` only when guests are really offered it: a missing main branch (`no_branch`) blocks
 * it even with the switch on, and is shown either way.
 */
export const get = staffQuery({
  capability: 'settings',
  args: {},
  handler: async (ctx) => {
    const settings = await readGuestPayments(ctx);
    const setup = settings.transferAccount ? await transferSetup(ctx, { ignoreSwitch: true }) : null;
    const transfer = !settings.transferAccount ? 'needs_account' as const
      : setup && 'blocker' in setup ? setup.blocker
      : settings.stayGuestTransfer ? 'on' as const : 'off' as const;
    const configKey = await guestStripeKey();
    const proof = currentPromptPayProof(settings, configKey);
    const cardProof = currentCardProof(settings, configKey);
    return {
      ...settings,
      readiness: {
        transfer,
        card: cardReadiness(settings, configKey),
        /** The trial card payment, refunded in full on this Stripe key. */
        cardProof: cardProof ? { paymentIntentId: cardProof.paymentIntentId, amountMinor: cardProof.amountMinor, confirmedAt: cardProof.confirmedAt ?? null } : null,
        /** A Stripe test key moves no money: `refused` for guests on the live site, `works_here` on a local one. */
        testMode: !stripeTestMode() ? null : onLiveSite() ? 'refused' as const : 'works_here' as const,
        promptpay: promptPayReadiness(settings, configKey),
        /** W1b-2: our own Thai QR screen for bills, with its own switch and proof. */
        embeddedPromptpay: embeddedPromptPayReadiness(settings, configKey),
        /**
         * The trial payment and full refund on this Stripe key. `apiVersion` is the webhook version its
         * events came with; `staleVersion` a different one a later stay event came with (back to trial).
         */
        promptPayProof: proof ? {
          paymentIntentId: proof.paymentIntentId, apiVersion: proof.apiVersion, amountMinor: proof.amountMinor ?? null, provedAt: proof.provedAt,
          confirmedAt: proof.confirmedAt ?? null, staleVersion: proof.staleVersion ?? null,
        } : null,
        /**
         * A new booking's date hold, in minutes. Thai QR never extends it and needs 32 minutes of it
         * left when the guest opens Stripe's page, so a short hold hides Thai QR on new bookings.
         */
        newStayHoldMinutes: (await getEffectiveSettings(ctx)).bookingRules.unpaidHoldMinutes,
      },
    };
  },
});

const accountInput = v.object({ bankName: v.string(), accountName: v.string(), accountNumber: v.string(), promptPayId: v.optional(v.string()) });

/** Omitted fields keep their saved value. `transferAccount: null` removes the account (transfer then stops). */
export const update = staffMutation({
  capability: 'settings',
  args: {
    expectedRevision: v.number(),
    stayGuestTransfer: v.optional(v.boolean()),
    /** W1b-1: guests may pay an order online. Turning it off stops new attempts; started ones still finish. */
    guestOrderPay: v.optional(v.boolean()),
    /** W1b-3: private guest pay pages. Turning it off stops new pay links and attempts; existing grants keep showing status. */
    guestPayPages: v.optional(v.boolean()),
    rememberGuestDetails: v.optional(v.boolean()),
    transferAccount: v.optional(v.union(v.null(), accountInput)),
    transferCheckHours: v.optional(v.number()),
    /** Card on Stripe's page. Turning it on starts a trial for the owner's own test stay, unless this Stripe key is already proven. */
    stripeHostedCard: v.optional(v.boolean()),
    /** The owner checked the recorded card payment and its refund. */
    confirmCardProof: v.optional(v.literal(true)),
    /**
     * W1a-2: Thai QR on Stripe's page. Turning it on starts a trial for the owner's own test stay;
     * a proof still valid for this Stripe key and webhook version skips the trial (see promptPayReadiness).
     */
    stripeHostedPromptPay: v.optional(v.boolean()),
    /** W1a-2: the owner checked the recorded trial payment (paid in a real bank app, browser closed) and its refund. */
    confirmPromptPayProof: v.optional(v.literal(true)),
    /**
     * W1b-2: our own Thai QR screen for bills. Turning it on starts a trial for the owner's own bills;
     * guests see it after the owner confirms a real payment (pos/onlinePayments confirmEmbeddedPromptPayProof).
     */
    stripeEmbeddedPromptPay: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const row = await getSiteSettingsRow(ctx);
    const before = resolveGuestPayments(row);
    if (args.expectedRevision !== before.revision) throw new ConvexError('Payment settings changed. Review the latest settings and try again.');
    if (args.transferCheckHours !== undefined && (!Number.isInteger(args.transferCheckHours)
      || args.transferCheckHours < TRANSFER_CHECK_HOURS.min || args.transferCheckHours > TRANSFER_CHECK_HOURS.max)) {
      throw new ConvexError(`Give staff ${TRANSFER_CHECK_HOURS.min}–${TRANSFER_CHECK_HOURS.max} whole hours to check a transfer.`);
    }
    let transferAccount = before.transferAccount;
    if (args.transferAccount === null) transferAccount = null;
    else if (args.transferAccount) {
      const clean = cleanTransferAccount(args.transferAccount);
      if (!sameAccount(clean, transferAccount)) transferAccount = { ...clean, version: (row?.guestPaymentConfig?.transferAccount?.version ?? 0) + 1 };
    }
    const stayGuestTransfer = args.stayGuestTransfer ?? before.stayGuestTransfer;
    if (stayGuestTransfer && !transferAccount) throw new ConvexError('Save the bank account before turning on bank transfer.');
    const now = Date.now();
    const stripeHostedPromptPay = args.stripeHostedPromptPay ?? before.stripeHostedPromptPay;
    const configKey = await guestStripeKey();
    if (stripeHostedPromptPay && !before.stripeHostedPromptPay && !configKey) throw new ConvexError(stripeTestMode() ? TEST_KEY_REFUSED : 'Connect Stripe before turning on Thai QR.');
    const stripeHostedCard = args.stripeHostedCard ?? before.stripeHostedCard;
    if (stripeHostedCard && !before.stripeHostedCard && !configKey) throw new ConvexError(stripeTestMode() ? TEST_KEY_REFUSED : 'Connect Stripe before turning on card.');
    const cardTrialEmail = !stripeHostedCard ? undefined
      : before.stripeHostedCard ? before.stripeCardTrialEmail ?? undefined : normalizeEmail(ctx.staff.email);
    let cardProof = before.stripeCardProof ?? undefined;
    if (args.confirmCardProof) {
      const current = currentCardProof(before, configKey);
      if (!stripeHostedCard || !current) throw new ConvexError('Make the card test payment and refund it in full first.');
      if (!current.confirmedAt) cardProof = { ...current, confirmedAt: now, confirmedBy: ctx.staff.email };
    }
    // Turning the switch on starts a trial for the owner's own stays; turning it off ends the trial.
    const trialEmail = !stripeHostedPromptPay ? undefined
      : before.stripeHostedPromptPay ? before.stripePromptPayTrialEmail ?? undefined : normalizeEmail(ctx.staff.email);
    const stripeEmbeddedPromptPay = args.stripeEmbeddedPromptPay ?? before.stripeEmbeddedPromptPay;
    if (stripeEmbeddedPromptPay && !before.stripeEmbeddedPromptPay && !configKey) throw new ConvexError(stripeTestMode() ? TEST_KEY_REFUSED : 'Connect Stripe before turning on Thai QR.');
    const embeddedTrialEmail = !stripeEmbeddedPromptPay ? undefined
      : before.stripeEmbeddedPromptPay ? before.stripeEmbeddedPromptPayTrialEmail ?? undefined : normalizeEmail(ctx.staff.email);
    let proof = before.stripePromptPayProof ?? undefined;
    if (args.confirmPromptPayProof) {
      const current = currentPromptPayProof(before, configKey);
      if (!stripeHostedPromptPay || !current) throw new ConvexError('Make the Thai QR test payment and refund it in full first.');
      if (current.staleVersion) throw new ConvexError(`Stripe now sends webhook API version ${current.staleVersion}, not ${current.apiVersion} as on the test payment. Make the test payment and refund it again.`);
      if (!current.confirmedAt) proof = { ...current, confirmedAt: now, confirmedBy: ctx.staff.email };
    }
    const guestPaymentConfig = {
      revision: before.revision + 1,
      stayGuestTransfer,
      guestOrderPay: args.guestOrderPay ?? before.guestOrderPay,
      guestPayPages: args.guestPayPages ?? before.guestPayPages,
      rememberGuestDetails: args.rememberGuestDetails ?? before.rememberGuestDetails,
      ...(transferAccount ? { transferAccount } : {}),
      transferCheckHours: args.transferCheckHours ?? before.transferCheckHours,
      stripeHostedCard,
      ...(cardTrialEmail ? { stripeCardTrialEmail: cardTrialEmail } : {}),
      ...(cardProof ? { stripeCardProof: cardProof } : {}),
      stripeHostedPromptPay,
      ...(trialEmail ? { stripePromptPayTrialEmail: trialEmail } : {}),
      ...(proof ? { stripePromptPayProof: proof } : {}),
      stripeEmbeddedPromptPay,
      ...(embeddedTrialEmail ? { stripeEmbeddedPromptPayTrialEmail: embeddedTrialEmail } : {}),
      ...(before.stripeEmbeddedPromptPayProof ? { stripeEmbeddedPromptPayProof: before.stripeEmbeddedPromptPayProof } : {}),
      updatedAt: now,
      updatedByEmail: ctx.staff.email,
    };
    if (row) await ctx.db.patch(row._id, { guestPaymentConfig });
    else await ctx.db.insert('siteSettings', { key: 'default', guestPaymentConfig, updatedAt: now, updatedByEmail: ctx.staff.email });
    const after = resolveGuestPayments({ guestPaymentConfig });
    // Guest pages name the ways to pay under Book.
    if (before.stayGuestTransfer !== after.stayGuestTransfer || before.stripeHostedPromptPay !== after.stripeHostedPromptPay
      || args.confirmPromptPayProof) await scheduleContactPagesInvalidation(ctx);
    await appendRecordHistory(ctx, { entityType: 'guestPayments', entityId: 'default', actor: ctx.staff.email, kind: 'updated', before, after });
    return { revision: after.revision };
  },
});

const publicPayMethodValidator = v.union(v.literal('transfer'), v.literal('promptpay'), v.literal('card'));

/** The ways a guest can pay right now. */
async function readyPayMethods(ctx: QueryCtx) {
  const [settings, effective, configKey] = await Promise.all([
    readGuestPayments(ctx),
    getEffectiveSettings(ctx),
    guestStripeKey(),
  ]);
  const setup = settings.stayGuestTransfer && settings.transferAccount ? await transferSetup(ctx) : null;
  const paymentMethods: Array<'transfer' | 'promptpay' | 'card'> = [];
  if (setup && !('blocker' in setup)) paymentMethods.push('transfer');
  if (
    promptPayReadiness(settings, configKey) === 'on' &&
    effective.bookingRules.unpaidHoldMinutes >= PROMPTPAY_MIN_STAY_HOLD_MINUTES
  ) {
    paymentMethods.push('promptpay');
  }
  if (cardReadiness(settings, configKey) === 'on') paymentMethods.push('card');
  return { rememberGuestDetails: settings.rememberGuestDetails, paymentMethods };
}
export { readyPayMethods };

/**
 * The guest-side switches and currently ready public ways to pay; no bank details or trial proof
 * (bank details are shown per booking, to its link holder; Thai QR is listed only once proven and confirmed).
 */
export const publicSwitches = publicQuery({
  returns: v.object({
    rememberGuestDetails: v.boolean(),
    paymentMethods: v.array(publicPayMethodValidator),
  }),
  reason: 'Anonymous guest switches and ready public payment method names with no account or booking data.',
  args: {},
  handler: async (ctx) => readyPayMethods(ctx),
});
