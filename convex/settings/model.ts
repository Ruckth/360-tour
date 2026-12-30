import type { Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import { internal } from '../_generated/api';
import type { ActionCtx, MutationCtx, QueryCtx } from '../_generated/server';
import type { transferAccountValidator } from './validators';
import type { EffectiveSettings } from '../shared/siteSettings';
import { mergeSiteSettings, CHAT_APPS, type ChatApp } from '../shared/siteSettings';
import { guestPolicyFrom, type GuestPolicy } from '../shared/guestPolicy';

export async function getSiteSettingsRow(ctx: QueryCtx) {
	return await ctx.db
		.query('siteSettings')
		.withIndex('by_key', (q) => q.eq('key', 'default'))
		.unique();
}

/** Whether the AI has ever answered on this app. Retention keeps answered lines, but erasing a guest removes theirs. */
const hasAnswered = async (ctx: QueryCtx, app: ChatApp) =>
	(await ctx.db.query('channelEvents').withIndex('by_channel_and_status_and_createdAt', (q) => q.eq('channel', app).eq('status', 'replied')).first()) !== null;

/**
 * Whether the AI answers on this chat app: what the owner chose, else whether it has answered there before, so an app
 * where guests already get answers goes on as it was. The website chat is not one of them.
 */
export async function channelAiOn(ctx: QueryCtx, channel: string): Promise<boolean> {
	const app = CHAT_APPS.find((known) => known === channel);
	return !app || ((await getSiteSettingsRow(ctx))?.channelAi?.[app] ?? await hasAnswered(ctx, app));
}

/** `channelAiOn`, writing an unchosen “AI answers” down the first time it is worked out: a quiet app never turns to staff only by itself. */
export async function settleChannelAi(ctx: MutationCtx, channel: string): Promise<boolean> {
	const app = CHAT_APPS.find((known) => known === channel);
	if (!app) return true;
	const row = await getSiteSettingsRow(ctx), chosen = row?.channelAi?.[app];
	if (chosen !== undefined) return chosen;
	if (!await hasAnswered(ctx, app)) return false;
	const channelAi = { ...row?.channelAi, [app]: true };
	// Nobody saved anything: the row keeps its date, and a new one reads as never saved.
	if (row) await ctx.db.patch(row._id, { channelAi });
	else await ctx.db.insert('siteSettings', { key: 'default', channelAi, updatedAt: 0, updatedByEmail: '' });
	return true;
}

export async function getEffectiveSettings(ctx: QueryCtx): Promise<EffectiveSettings> {
	return mergeSiteSettings(await getSiteSettingsRow(ctx));
}

export async function loadSettings(ctx: ActionCtx): Promise<EffectiveSettings> {
	return await ctx.runQuery(internal.settings.settings.effective, {});
}

/** The guest policy (shared/guestPolicy) from one Settings read, with its policy revision. */
export async function getGuestPolicy(ctx: QueryCtx): Promise<GuestPolicy> {
	return guestPolicyFrom(await getEffectiveSettings(ctx));
}

/** W1a guest payment settings (settings/guestPayments.ts owns their endpoints). Every switch is off when missing. */
export type TransferAccount = Infer<typeof transferAccountValidator>;
export type GuestPaymentSettings = {
  revision: number;
  /** Guests may pay a stay by bank transfer (needs the account). */
  stayGuestTransfer: boolean;
  /** W1b-1: guests may pay an order online (pos/private/onlinePayment.ts). Off stops new attempts only. */
  guestOrderPay: boolean;
  /** W1b-3: private guest pay pages (/pay/<token>). Off stops new links and attempts; existing grants keep showing status. */
  guestPayPages: boolean;
  /** The booking form may offer to remember the guest's details on their device. */
  rememberGuestDetails: boolean;
  transferAccount: TransferAccount | null;
  /** How long staff have to find a transfer after the guest says it was sent. */
  transferCheckHours: number;
  /** Card on Stripe's hosted page, for guests. See cardReadiness. */
  stripeHostedCard: boolean;
  stripeCardTrialEmail: string | null;
  stripeCardProof: CardProof | null;
  /** W1a-2: Thai QR (PromptPay) on Stripe's hosted page. See promptPayReadiness. */
  stripeHostedPromptPay: boolean;
  stripePromptPayTrialEmail: string | null;
  stripePromptPayProof: PromptPayProof | null;
  /** W1b-2: our own Thai QR screen for bills (embedded Stripe PromptPay). See embeddedPromptPayReadiness. */
  stripeEmbeddedPromptPay: boolean;
  stripeEmbeddedPromptPayTrialEmail: string | null;
  stripeEmbeddedPromptPayProof: EmbeddedPromptPayProof | null;
};
export type EmbeddedPromptPayProof = NonNullable<NonNullable<Doc<'siteSettings'>['guestPaymentConfig']>['stripeEmbeddedPromptPayProof']>;
type CardProof = NonNullable<NonNullable<Doc<'siteSettings'>['guestPaymentConfig']>['stripeCardProof']>;
type PromptPayProof = NonNullable<NonNullable<Doc<'siteSettings'>['guestPaymentConfig']>['stripePromptPayProof']>;

export const TRANSFER_CHECK_HOURS = { min: 1, max: 24, fallback: 24 } as const;

export function resolveGuestPayments(row: Pick<Doc<'siteSettings'>, 'guestPaymentConfig'> | null): GuestPaymentSettings {
  const config = row?.guestPaymentConfig;
  const hours = config?.transferCheckHours;
  return {
    revision: config?.revision ?? 0,
    stayGuestTransfer: config?.stayGuestTransfer === true,
    guestOrderPay: config?.guestOrderPay === true,
    guestPayPages: config?.guestPayPages === true,
    rememberGuestDetails: config?.rememberGuestDetails === true,
    transferAccount: config?.transferAccount ?? null,
    transferCheckHours: typeof hours === 'number' && Number.isInteger(hours) && hours >= TRANSFER_CHECK_HOURS.min && hours <= TRANSFER_CHECK_HOURS.max
      ? hours : TRANSFER_CHECK_HOURS.fallback,
    stripeHostedCard: config?.stripeHostedCard === true,
    stripeCardTrialEmail: config?.stripeCardTrialEmail ?? null,
    stripeCardProof: config?.stripeCardProof ?? null,
    stripeHostedPromptPay: config?.stripeHostedPromptPay === true,
    stripePromptPayTrialEmail: config?.stripePromptPayTrialEmail ?? null,
    stripePromptPayProof: config?.stripePromptPayProof ?? null,
    stripeEmbeddedPromptPay: config?.stripeEmbeddedPromptPay === true,
    stripeEmbeddedPromptPayTrialEmail: config?.stripeEmbeddedPromptPayTrialEmail ?? null,
    stripeEmbeddedPromptPayProof: config?.stripeEmbeddedPromptPayProof ?? null,
  };
}

/** The current guest payment settings, for other backend domains (settings/model.ts). */
export async function readGuestPayments(ctx: QueryCtx): Promise<GuestPaymentSettings> {
  return resolveGuestPayments(await getSiteSettingsRow(ctx));
}

/** Transfer is offered only with the switch on and an account saved. */
export function transferAccountReady(settings: GuestPaymentSettings): TransferAccount | null {
  return settings.stayGuestTransfer ? settings.transferAccount : null;
}

/** Topics kept; a new one takes the place of the one nobody asked for longest. */
const MISSING_GUIDES = 100;

/**
 * Ask AI had no guide for something: one more for its topic. A topic is two to six words. Anything else (a question, a
 * phone number, an address) may be what somebody typed, so it is not kept. A guest's name can still slip in: erasing
 * that guest takes it out (ERASURE_RULES).
 */
export async function noteMissingGuide(ctx: MutationCtx, asked: string): Promise<void> {
  const topic = asked.trim().replace(/\s+/g, ' ').toLowerCase(), lastAt = Date.now();
  if (topic.length > 60 || !/^[a-z][a-z0-9'’&/-]*( [a-z0-9'’&/-]+){1,5}$/.test(topic) || topic.replace(/\D/g, '').length > 3 || /^(how|where|what|why|when|who|can|could|do|does|is)\b/.test(topic)) return;
  const row = await ctx.db.query('howToMissing').withIndex('by_topic', (q) => q.eq('topic', topic)).unique();
  if (row) return await ctx.db.patch('howToMissing', row._id, { times: row.times + 1, lastAt });
  const kept = await ctx.db.query('howToMissing').withIndex('by_lastAt').take(MISSING_GUIDES);
  if (kept.length === MISSING_GUIDES) await ctx.db.delete('howToMissing', kept[0]._id);
  await ctx.db.insert('howToMissing', { topic, times: 1, lastAt });
}

// Backend settings interface: named plain implementations, never endpoint aliases.
export { cashierRules } from './cashierPolicy';
export { resolveAppointmentIntake, resolvePropertyIntake } from './intakeProfileStore';
export { aiModel, type AiConnection, type AiUse } from './aiProviders';
