import { ConvexError, v, type Infer } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { internalMutation, internalQuery, publicAction, publicMutation, publicQuery } from '../auth/model';
import {
  cancelUnsentOrderTransferCheck, gatewayFor, guestCheckView, type CancelOutcome, type LookupOutcome,
} from '../bookings/model';
import { readGuestPayments } from '../settings/model';
import { attemptKey as cleanAttemptKey } from '../shared/bookingMoney';
import { randomSecret, sha256 } from '../shared/displayTokens';
import { guestPayMethod, guestSaleSource, payMode } from '../shared/financeValidators';
import { gatewayMethod, gatewayMode, presentation } from '../shared/gatewayValidators';
import { MESSAGE_LANGUAGES, messageLanguage, type MessageLanguage } from '../shared/guestProfileOptions';
import { formatReceiptNumber, lineNet, orderTotals } from '../shared/orderMath';
import { DAY_MS } from '../shared/time';
import { guestPayGrantScope, onlineAttemptState } from './onlinePaymentTables';
import {
  closeOnlineAttemptUnpaid, guestLineProblem, guestPayableLines, markOrderTransferSent, openDeskInstruction, orderPayChoices,
  readOnlineAttempt, startOrderTransfer, type GuestPayChoice,
} from './private/onlinePayment';
import { MAX_LINES } from './private/orderLines';
import { isOpenOrder } from './private/orderLinks';
import { pendingApproval } from './private/staffApprovalState';
import { readEnv } from '../lib/env';

/**
 * W1b-3: one private pay page (/pay/<token>) for anything a guest owes on a POS order.
 *
 * Secret-link discipline (Contract C): random 32-byte secrets stored only as purpose-labelled
 * SHA-256 hashes. Every invalid, expired, revoked or missing link gets the same `unavailable` answer.
 * Low-information view: one order, no trip, first name only (no email, phone, address, or internal IDs).
 *
 * Switch `guestPayPages` (default off in settings): turning it off stops issuing new pay links and
 * starting new attempts; existing grants continue showing safe pending/paid/refund status and receipts,
 * and an already-started transfer can still be marked sent.
 */

export type GuestPayGrantScope = Doc<'guestPayGrants'>['scope'];
type GuestOrigin = Doc<'guestPayGrants'>['saleOrigin'];
type Attempt = Doc<'onlinePaymentAttempts'>;

/** `randomSecret()`: 32 random bytes, base64url. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const PURGE_BATCH = 200;
/** Default lifetime for a new `bill_pay` grant when the caller does not pass an earlier deadline. */
export const DEFAULT_PAY_GRANT_TTL_MS = 7 * DAY_MS;
/** Narrow `provider_return` grants live long enough to show post-return status and receipts, capped by the parent grant. */
const PROVIDER_RETURN_TTL_MS = 7 * DAY_MS;

const OPEN_STATES: ReadonlySet<Attempt['state']> = new Set(['reserved', 'presented', 'processing', 'recovery']);

function refuse(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

/** Purpose-labelled hash so a pay-page token can never collide with any other token kind. */
export function payTokenHash(token: string): Promise<string> {
  return sha256(`guest-pay-link:v1:${token}`);
}

function resolveLocale(requested: string | undefined, saved: MessageLanguage | undefined): MessageLanguage {
  return MESSAGE_LANGUAGES.find(lang => lang === requested) ?? saved ?? 'en';
}

function validSiteUrl(): string {
  const siteUrl = readEnv('SITE_URL')?.replace(/\/+$/, '');
  if (!siteUrl || (!/^https:\/\/[^\s]+$/.test(siteUrl) && !/^http:\/\/localhost(?::\d+)?$/.test(siteUrl))) {
    refuse('payments_unconfigured', 'Online payments are not configured.');
  }
  return siteUrl;
}

/** First name only, trimmed and bounded; never full name, email, or phone. */
function firstNameOnly(name: string | undefined): string | null {
  const clean = name?.trim().replace(/\s+/g, ' ');
  if (!clean) return null;
  const first = clean.split(' ')[0]?.slice(0, 40) ?? '';
  return first || null;
}

// --- Validators (explicit no-login contracts) ---

const payChoiceValidator = v.object({
  method: guestPayMethod,
  providerId: v.union(v.string(), v.null()),
  mode: payMode,
});

const guestPayPhaseValidator = v.union(
  v.literal('ready'),
  v.literal('waiting_transfer'),
  v.literal('processing'),
  v.literal('paid'),
  v.literal('closed_unpaid'),
  v.literal('refund_pending'),
  v.literal('refunded'),
  v.literal('needs_help'),
);

export type GuestPayPhase = Infer<typeof guestPayPhaseValidator>;

const priceLineValidator = v.object({
  key: v.string(),
  kind: v.string(),
  label: v.string(),
  qty: v.number(),
  amountMinor: v.number(),
});

const transferCheckViewValidator = v.object({
  state: v.union(v.literal('reserved'), v.literal('submitted'), v.literal('confirmed'), v.literal('closed')),
  amountMinor: v.number(),
  currency: v.string(),
  reference: v.string(),
  account: v.object({
    bankName: v.string(),
    accountName: v.string(),
    accountNumber: v.string(),
    promptPayId: v.union(v.string(), v.null()),
  }),
  holdUntil: v.number(),
  submittedAt: v.union(v.number(), v.null()),
  closeReason: v.union(
    v.literal('not_found'),
    v.literal('deadline'),
    v.literal('not_sent'),
    v.literal('card_chosen'),
    v.literal('stay_changed'),
    v.null(),
  ),
  receiptNumber: v.union(v.string(), v.null()),
});

function publicTransferView(check: Awaited<ReturnType<typeof guestCheckView>>): Infer<typeof transferCheckViewValidator> {
  return {
    state: check.state,
    amountMinor: check.amountMinor,
    currency: check.currency,
    reference: check.reference,
    account: check.account,
    holdUntil: check.holdUntil,
    submittedAt: check.submittedAt,
    closeReason: check.closeReason,
    receiptNumber: check.receiptNumber,
  };
}

const activeAttemptViewValidator = v.object({
  attemptKey: v.string(),
  method: guestPayMethod,
  mode: payMode,
  state: onlineAttemptState,
  amountMinor: v.number(),
  currency: v.string(),
  holdUntil: v.number(),
  presentation: v.union(presentation, v.null()),
  /** True when a gateway create is still in flight or a webhook arrived before the create reply saved. */
  recoveringPresentation: v.boolean(),
});

const gatewayAttemptResultValidator = v.object({
  attemptKey: v.string(),
  state: onlineAttemptState,
  method: guestPayMethod,
  mode: payMode,
  amountMinor: v.number(),
  currency: v.string(),
  holdUntil: v.number(),
  presentation: v.union(presentation, v.null()),
});

const guestPayViewResult = v.union(
  v.object({ state: v.literal('unavailable') }),
  v.object({
    state: v.literal('ok'),
    scope: guestPayGrantScope,
    revision: v.number(),
    orderNumber: v.number(),
    currency: v.string(),
    dueMinor: v.number(),
    subtotalMinor: v.number(),
    discountMinor: v.number(),
    vatMinor: v.number(),
    locale: messageLanguage,
    payerFirstName: v.union(v.string(), v.null()),
    lines: v.array(priceLineValidator),
    choices: v.array(payChoiceValidator),
    phase: guestPayPhaseValidator,
    presentationUntil: v.optional(v.number()),
    closedReason: v.union(v.string(), v.null()),
    deskCollecting: v.boolean(),
    activeAttempt: v.union(activeAttemptViewValidator, v.null()),
    transferCheck: v.union(transferCheckViewValidator, v.null()),
    paid: v.union(v.null(), v.object({
      receiptNumber: v.union(v.string(), v.null()),
      paidAt: v.union(v.number(), v.null()),
      method: v.union(guestPayMethod, v.null()),
    })),
    refund: v.union(v.null(), v.object({
      amountMinor: v.number(),
      currency: v.string(),
      state: v.union(v.literal('pending'), v.literal('settled'), v.literal('needs_help')),
    })),
  }),
);

// --- Grant helpers (plain server functions; no raw secrets stored) ---

function orderGrants(ctx: Pick<QueryCtx, 'db'>, orderId: Id<'orders'>, scope: GuestPayGrantScope) {
  return ctx.db
    .query('guestPayGrants')
    .withIndex('by_orderId_and_scope_and_version', q => q.eq('orderId', orderId).eq('scope', scope))
    .order('desc');
}

export async function revokeOrderPayGrants(
  ctx: MutationCtx,
  orderId: Id<'orders'>,
  scope: GuestPayGrantScope,
  reason: NonNullable<Doc<'guestPayGrants'>['revokedReason']>,
  now: number,
  cursor: string | null = null,
): Promise<{ closed: number; latestVersion: number; continueCursor: string | null }> {
  const page = await orderGrants(ctx, orderId, scope).paginate({ cursor, numItems: PURGE_BATCH });
  let closed = 0;
  for (const grant of page.page) {
    if (grant.revokedAt !== undefined) continue;
    await ctx.db.patch(grant._id, { revokedAt: now, revokedReason: reason });
    closed += 1;
  }
  return {
    closed,
    latestVersion: cursor === null ? (page.page[0]?.version ?? 0) : 0,
    continueCursor: page.isDone ? null : page.continueCursor,
  };
}

function hasStayLine(lines: readonly Doc<'orderLines'>[]): boolean {
  return lines.some(line => guestLineProblem(line) === 'room_needs_stay_pay');
}

export type IssuedPayGrant = { token: string; grantId: Id<'guestPayGrants'>; version: number; expiresAt: number };

/**
 * Issues a new secret pay grant for one open non-stay order. Returns null while `guestPayPages` is off
 * (or when the order is missing, not open, or carries a stay/room line). Replaces previous live
 * `bill_pay` and `provider_return` grants for the same order in the same transaction. Returns the raw
 * secret once; only its SHA-256 hash is persisted.
 */
export async function issueGuestPayGrant(
  ctx: MutationCtx,
  input: {
    orderId: Id<'orders'>;
    saleOrigin: GuestOrigin;
    source: Infer<typeof guestSaleSource>;
    actor: string;
    expiresAt?: number;
  },
  now = Date.now(),
): Promise<IssuedPayGrant | null> {
  if (!(await readGuestPayments(ctx)).guestPayPages) return null;
  const order = await ctx.db.get(input.orderId);
  if (!order || !isOpenOrder(order)) return null;
  const orderLines = await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(MAX_LINES + 1);
  if (hasStayLine(orderLines)) return null;
  const expiresAt = input.expiresAt ?? now + DEFAULT_PAY_GRANT_TTL_MS;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return null;
  const { latestVersion, continueCursor: moreBillPay } = await revokeOrderPayGrants(ctx, order._id, 'bill_pay', 'replaced', now);
  if (moreBillPay) {
    await ctx.scheduler.runAfter(0, internal.pos.guestPay.revokePayGrants, { orderId: order._id, scope: 'bill_pay', cursor: moreBillPay });
  }
  const { continueCursor: moreReturn } = await revokeOrderPayGrants(ctx, order._id, 'provider_return', 'replaced', now);
  if (moreReturn) {
    await ctx.scheduler.runAfter(0, internal.pos.guestPay.revokePayGrants, { orderId: order._id, scope: 'provider_return', cursor: moreReturn });
  }
  const token = randomSecret();
  const version = latestVersion + 1;
  const grantId = await ctx.db.insert('guestPayGrants', {
    tokenHash: await payTokenHash(token),
    scope: 'bill_pay',
    obligationKind: 'order',
    orderId: order._id,
    saleOrigin: input.saleOrigin,
    source: input.source,
    version,
    issuedAt: now,
    issuedBy: input.actor,
    expiresAt,
  });
  return { token, grantId, version, expiresAt };
}

/** Issues a narrow read-only `provider_return` grant scoped to one attempt (never exceeds parent grant expiry). */
async function issueProviderReturnGrant(
  ctx: MutationCtx,
  parent: Doc<'guestPayGrants'>,
  attemptKey: string,
  now: number,
): Promise<string> {
  const latest = (await orderGrants(ctx, parent.orderId, 'provider_return').first())?.version ?? 0;
  const token = randomSecret();
  const expiresAt = Math.min(parent.expiresAt, now + PROVIDER_RETURN_TTL_MS);
  await ctx.db.insert('guestPayGrants', {
    tokenHash: await payTokenHash(token),
    scope: 'provider_return',
    obligationKind: 'order',
    orderId: parent.orderId,
    attemptKey,
    saleOrigin: parent.saleOrigin,
    source: parent.source,
    version: latest + 1,
    issuedAt: now,
    issuedBy: `grant:v${parent.version}`,
    expiresAt,
  });
  return token;
}

/**
 * Resolves a secret token to its active grant and order, or null for any malformed, unknown,
 * revoked, expired, or missing-order link. Malformed tokens are hashed too for uniform work.
 */
export async function readGuestPayGrant(
  ctx: QueryCtx,
  token: string,
  now = Date.now(),
): Promise<{ grant: Doc<'guestPayGrants'>; order: Doc<'orders'> } | null> {
  const shaped = TOKEN_SHAPE.test(token);
  const tokenHash = await payTokenHash(shaped ? token : '');
  if (!shaped) return null;
  const grant = await ctx.db.query('guestPayGrants').withIndex('by_tokenHash', q => q.eq('tokenHash', tokenHash)).first();
  if (!grant || grant.revokedAt !== undefined || now >= grant.expiresAt) return null;
  const order = await ctx.db.get(grant.orderId);
  if (!order) return null;
  return { grant, order };
}

async function requireBillPayGrant(ctx: QueryCtx, token: string, now = Date.now()) {
  const resolved = await readGuestPayGrant(ctx, token, now);
  if (!resolved || resolved.grant.scope !== 'bill_pay') {
    refuse('link_unavailable', 'This payment link no longer works.');
  }
  return resolved;
}

// --- Server projection helpers ---

/** Deduplicates PromptPay when both embedded and hosted are ready: prefer our own embedded QR screen. */
function dedupeChoices(raw: readonly GuestPayChoice[]): GuestPayChoice[] {
  const hasEmbeddedPromptPay = raw.some(c => c.method === 'promptpay' && c.mode === 'embedded');
  return raw.filter(c => !(hasEmbeddedPromptPay && c.method === 'promptpay' && c.mode === 'hosted'));
}

/** Reads the order's active attempt, or its most recent finished/closed attempt (bounded point reads). */
async function relevantAttempt(ctx: QueryCtx, grant: Doc<'guestPayGrants'>, order: Doc<'orders'>): Promise<Attempt | null> {
  if (grant.scope === 'provider_return' && grant.attemptKey) {
    const bound = await readOnlineAttempt(ctx, grant.attemptKey);
    if (bound && bound.orderId === order._id) return bound;
  }
  if (order.activeOnlineAttemptId) {
    const active = await ctx.db.get(order.activeOnlineAttemptId);
    if (active && active.orderId === order._id) return active;
  }
  const candidates = await Promise.all(
    (['captured', 'paid_after_hold', 'recovery', 'closed_unpaid'] as const).map(state =>
      ctx.db.query('onlinePaymentAttempts').withIndex('by_orderId_and_state', q => q.eq('orderId', order._id).eq('state', state)).order('desc').first(),
    ),
  );
  let latest: Attempt | null = null;
  for (const row of candidates) {
    if (row && (!latest || row.updatedAt > latest.updatedAt)) latest = row;
  }
  return latest;
}

async function refundSummary(ctx: QueryCtx, attemptId: Id<'onlinePaymentAttempts'>) {
  const rows = await ctx.db.query('onlineRefunds').withIndex('by_attemptId', q => q.eq('attemptId', attemptId)).take(10);
  if (!rows.length) return null;
  const currency = rows[0].currency;
  const amountMinor = rows.reduce((sum, row) => sum + row.amountMinor, 0);
  const needsHelp = rows.some(row => (row.state === 'failed' || row.state === 'manual_required') && !row.resolution);
  if (needsHelp) return { amountMinor, currency, state: 'needs_help' as const };
  const allDone = rows.every(row => row.state === 'settled' || Boolean(row.resolution));
  return { amountMinor, currency, state: allDone ? 'settled' as const : 'pending' as const };
}

function safeClosedReason(reason: string | undefined): string {
  switch (reason) {
    case 'payment_failed':
    case 'hold_ended':
    case 'provider_closed':
    case 'provider_refused':
    case 'transfer_not_found':
    case 'transfer_deadline':
    case 'transfer_not_sent':
    case 'transfer_card_chosen':
    case 'staff_closed':
      return reason;
    default:
      return 'closed';
  }
}

async function eligibleChoices(ctx: QueryCtx, grant: Doc<'guestPayGrants'>, order: Doc<'orders'>, dueMinor: number): Promise<GuestPayChoice[]> {
  if (grant.scope !== 'bill_pay' || !isOpenOrder(order)) return [];
  const settings = await readGuestPayments(ctx);
  if (!settings.guestPayPages) return [];
  if (order.activeAttemptId || await openDeskInstruction(ctx, order._id) || await pendingApproval(ctx, order._id)) return [];
  try {
    await guestPayableLines(ctx, order);
  } catch {
    return [];
  }
  return dedupeChoices(await orderPayChoices(ctx, order, dueMinor));
}

// --- Public endpoints (secret-link capability, explicit returns + reason) ---

/** Private pay-only projection for one order. Every wrong, expired or revoked link gets `unavailable`. */
export const view = publicQuery({
  reason: 'Private guest pay page (W1b-3): hashed expiring grant opens one bill with low-information pay-only fields; invalid links return unavailable.',
  args: { token: v.string(), locale: v.optional(v.string()) },
  returns: guestPayViewResult,
  handler: async (ctx, args): Promise<Infer<typeof guestPayViewResult>> => {
    const now = Date.now();
    const resolved = await readGuestPayGrant(ctx, args.token, now);
    if (!resolved) return { state: 'unavailable' };
    const { grant, order } = resolved;

    const attempt = await relevantAttempt(ctx, grant, order);
    const refund = attempt ? await refundSummary(ctx, attempt._id) : null;

    // A discarded bill with no paid/refund history has nothing to show (fail closed).
    if (order.status === 'discarded' && !refund && attempt?.state !== 'captured' && attempt?.state !== 'paid_after_hold') {
      return { state: 'unavailable' };
    }
    if (order.status === 'void' && !refund && !order.paidAt) {
      return { state: 'unavailable' };
    }

    const [rawLines, customer] = await Promise.all([
      ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(MAX_LINES + 1),
      order.customerId ? ctx.db.get(order.customerId) : Promise.resolve(null),
    ]);
    // Defence in depth ("one order, no trip"): never expose stay/room lines or villa names on the bill pay page.
    if (hasStayLine(rawLines)) return { state: 'unavailable' };
    const visibleLines = rawLines.slice(0, MAX_LINES);
    const totals = orderTotals(visibleLines);
    const lines = visibleLines.map((line, index) => ({
      key: `line-${index}`,
      kind: line.kind,
      label: line.name,
      qty: line.qty,
      amountMinor: lineNet(line),
    }));
    const payerFirstName = customer && !customer.mergedInto
      ? firstNameOnly(customer.name)
      : firstNameOnly(order.customerSnapshot?.name);
    const locale = resolveLocale(args.locale, order.guestLocale);
    const dueMinor = attempt && OPEN_STATES.has(attempt.state) ? attempt.quote.amountMinor : totals.due;

    const transferDoc = attempt?.transferCheckId ? await ctx.db.get(attempt.transferCheckId) : null;
    const transferCheck = transferDoc ? publicTransferView(await guestCheckView(ctx, transferDoc)) : null;
    const deskCollecting = isOpenOrder(order) && !order.activeOnlineAttemptId
      && Boolean(order.activeAttemptId || await openDeskInstruction(ctx, order._id) || await pendingApproval(ctx, order._id));

    let phase: GuestPayPhase = 'ready';
    let presentationUntil: number | undefined;
    let closedReason: string | null = null;
    let paid: { receiptNumber: string | null; paidAt: number | null; method: Infer<typeof guestPayMethod> | null } | null = null;
    let activeAttempt: Infer<typeof activeAttemptViewValidator> | null = null;

    const isPaidOrder = order.status === 'paid' || attempt?.state === 'captured' || transferCheck?.state === 'confirmed';
    if (isPaidOrder) {
      if (refund?.state === 'needs_help') phase = 'needs_help';
      else if (refund?.state === 'settled') phase = 'refunded';
      else if (refund?.state === 'pending') phase = 'refund_pending';
      else phase = 'paid';
      paid = {
        receiptNumber: order.status === 'paid' && order.receiptNumber !== undefined
          ? formatReceiptNumber(order.receiptNumber)
          : transferCheck?.receiptNumber ?? null,
        paidAt: order.paidAt ?? null,
        method: attempt?.state === 'captured' ? attempt.method : transferCheck?.state === 'confirmed' ? 'transfer' : null,
      };
    } else if (order.status === 'void') {
      phase = refund?.state === 'settled' ? 'refunded' : refund?.state === 'pending' ? 'refund_pending' : 'needs_help';
    } else if (attempt?.state === 'paid_after_hold') {
      phase = refund?.state === 'needs_help' ? 'needs_help' : refund?.state === 'settled' ? 'refunded' : 'refund_pending';
    } else if (attempt?.state === 'recovery') {
      phase = 'needs_help';
    } else if (attempt && OPEN_STATES.has(attempt.state)) {
      if (attempt.method === 'transfer' && transferCheck && (transferCheck.state === 'reserved' || transferCheck.state === 'submitted')) {
        phase = 'waiting_transfer';
        presentationUntil = transferCheck.holdUntil;
        activeAttempt = {
          attemptKey: attempt.attemptKey,
          method: attempt.method,
          mode: attempt.mode,
          state: attempt.state,
          amountMinor: attempt.quote.amountMinor,
          currency: attempt.quote.currency,
          holdUntil: transferCheck.holdUntil,
          presentation: null,
          recoveringPresentation: false,
        };
      } else {
        phase = 'processing';
        const pres = attempt.presentation ?? null;
        presentationUntil = pres?.kind === 'qr' && pres.validUntil ? pres.validUntil : attempt.holdUntil;
        activeAttempt = {
          attemptKey: attempt.attemptKey,
          method: attempt.method,
          mode: attempt.mode,
          state: attempt.state,
          amountMinor: attempt.quote.amountMinor,
          currency: attempt.quote.currency,
          holdUntil: attempt.holdUntil,
          presentation: pres,
          // A webhook may arrive and move an attempt to `processing` before create() saves its QR or link.
          recoveringPresentation: !pres && (attempt.state === 'reserved' || attempt.state === 'processing'),
        };
      }
    } else if (attempt?.state === 'closed_unpaid' && attempt.closedReason !== 'switched_method' && attempt.closedReason !== 'transfer_card_chosen') {
      phase = 'closed_unpaid';
      closedReason = safeClosedReason(attempt.closedReason);
    } else if (deskCollecting) {
      phase = 'needs_help';
    } else {
      phase = 'ready';
    }

    // Choices are offered when starting fresh, retrying after a closed or refunded unpaid attempt, or
    // switching from an open presented gateway attempt (embedded QR or hosted checkout) or unsent transfer —
    // never while a sent transfer or in-flight bank confirmation holds the bill.
    const canOfferChoices = phase === 'ready'
      || phase === 'closed_unpaid'
      || (phase === 'refunded' && isOpenOrder(order) && !order.activeOnlineAttemptId && !deskCollecting)
      || (phase === 'waiting_transfer' && transferCheck?.state === 'reserved')
      || (phase === 'processing' && activeAttempt?.state === 'presented');
    const choices = canOfferChoices ? await eligibleChoices(ctx, grant, order, dueMinor) : [];

    return {
      state: 'ok',
      scope: grant.scope,
      revision: order.revision,
      orderNumber: order.orderNumber,
      currency: order.currency,
      dueMinor,
      subtotalMinor: totals.subtotal,
      discountMinor: totals.discount,
      vatMinor: totals.vat,
      locale,
      payerFirstName,
      lines,
      choices,
      phase,
      ...(presentationUntil !== undefined ? { presentationUntil } : {}),
      closedReason,
      deskCollecting,
      activeAttempt,
      transferCheck: phase === 'waiting_transfer' ? transferCheck : null,
      paid,
      refund,
    };
  },
});

/** Admits a guest gateway start (grant check + `guestPayPages` switch + narrow `provider_return` grant). */
export const prepareGatewayStart = internalMutation({
  args: {
    token: v.string(),
    attemptKey: v.string(),
    method: gatewayMethod,
    mode: gatewayMode,
    locale: v.optional(v.string()),
  },
  returns: v.object({
    orderId: v.id('orders'),
    attemptKey: v.string(),
    saleOrigin: v.union(v.literal('guest_web'), v.literal('guest_trip'), v.literal('guest_villa_menu'), v.literal('guest_chat')),
    source: guestSaleSource,
    locale: messageLanguage,
    returnToken: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const { grant, order } = await requireBillPayGrant(ctx, args.token, now);
    const key = cleanAttemptKey(args.attemptKey);
    const locale = resolveLocale(args.locale, order.guestLocale);

    // Replaying an already-started attempt for this order stays allowed even after `guestPayPages` is turned off.
    const replay = await readOnlineAttempt(ctx, key);
    if (replay) {
      if (replay.orderId !== order._id) refuse('payment_key_conflict', 'This payment key was already used.');
      return { orderId: order._id, attemptKey: key, saleOrigin: grant.saleOrigin, source: grant.source, locale, returnToken: null };
    }
    // If an active open attempt with the same method/mode already exists on this order (e.g. reload/double-tap), reuse it.
    if (order.activeOnlineAttemptId) {
      const active = await ctx.db.get(order.activeOnlineAttemptId);
      if (active && active.orderId === order._id && active.method === args.method && active.mode === args.mode) {
        return { orderId: order._id, attemptKey: active.attemptKey, saleOrigin: grant.saleOrigin, source: grant.source, locale, returnToken: null };
      }
      refuse('payment_in_progress', 'A payment for this bill is already in progress.');
    }

    if (!(await readGuestPayments(ctx)).guestPayPages) {
      refuse('guest_pay_pages_off', 'Online payment pages are currently paused.');
    }
    const returnToken = await issueProviderReturnGrant(ctx, grant, key, now);
    return { orderId: order._id, attemptKey: key, saleOrigin: grant.saleOrigin, source: grant.source, locale, returnToken };
  },
});

/**
 * Starts (or replays) a gateway payment (hosted card, hosted PromptPay, or embedded PromptPay QR)
 * after validating the guest's `bill_pay` grant. Passes a narrow `provider_return` URL to the
 * gateway so the raw `bill_pay` token never leaves our origin.
 */
export const startGateway = publicAction({
  reason: 'Private guest pay page (W1b-3): validates bill_pay grant and guestPayPages switch, then delegates to internal pos/onlinePayments:startGatewayPayment with a narrow provider_return URL.',
  args: {
    token: v.string(),
    attemptKey: v.string(),
    method: gatewayMethod,
    mode: gatewayMode,
    locale: v.optional(v.string()),
  },
  returns: gatewayAttemptResultValidator,
  handler: async (ctx, args): Promise<Infer<typeof gatewayAttemptResultValidator>> => {
    const siteUrl = validSiteUrl();
    const prepared = await ctx.runMutation(internal.pos.guestPay.prepareGatewayStart, args);
    const prefix = prepared.locale === 'en' ? '' : `/${prepared.locale}`;
    const returnUrl = `${siteUrl}${prefix}/pay/${prepared.returnToken ?? 'return'}`;
    return await ctx.runAction(internal.pos.onlinePayments.startGatewayPayment, {
      orderId: prepared.orderId,
      attemptKey: prepared.attemptKey,
      method: args.method,
      mode: args.mode,
      saleOrigin: prepared.saleOrigin,
      locale: prepared.locale,
      source: prepared.source,
      returnUrl,
    });
  },
});

/** Starts (or replays) bank transfer instructions for the bill bound to this `bill_pay` grant. */
export const startTransfer = publicMutation({
  reason: 'Private guest pay page (W1b-3): validates bill_pay grant and guestPayPages switch, then reserves server transfer instructions for this order.',
  args: { token: v.string(), attemptKey: v.string(), locale: v.optional(v.string()) },
  returns: transferCheckViewValidator,
  handler: async (ctx, args) => {
    const now = Date.now();
    const { grant, order } = await requireBillPayGrant(ctx, args.token, now);
    const key = cleanAttemptKey(args.attemptKey);
    const replay = await readOnlineAttempt(ctx, key);
    if (replay) {
      if (replay.orderId !== order._id) refuse('payment_key_conflict', 'This payment key was already used.');
    } else if (order.activeOnlineAttemptId) {
      const active = await ctx.db.get(order.activeOnlineAttemptId);
      if (active && active.orderId === order._id && active.method === 'transfer' && active.transferCheckId) {
        const existingCheck = await ctx.db.get(active.transferCheckId);
        if (existingCheck) return publicTransferView(await guestCheckView(ctx, existingCheck));
      }
      refuse('payment_in_progress', 'A payment for this bill is already in progress.');
    } else if (!(await readGuestPayments(ctx)).guestPayPages) {
      refuse('guest_pay_pages_off', 'Online payment pages are currently paused.');
    }
    return publicTransferView(await startOrderTransfer(ctx, {
      orderId: order._id,
      attemptKey: key,
      saleOrigin: grant.saleOrigin,
      locale: resolveLocale(args.locale, order.guestLocale),
      source: grant.source,
    }));
  },
});

/** Marks an already-reserved transfer as sent ("I've sent it"). Still allowed after `guestPayPages` turns off so started transfers finish. */
export const markTransferSent = publicMutation({
  reason: 'Private guest pay page (W1b-3): validates bill_pay grant and attempt ownership before freezing the transfer check deadline once.',
  args: { token: v.string(), attemptKey: v.string() },
  returns: transferCheckViewValidator,
  handler: async (ctx, args) => {
    const { order } = await requireBillPayGrant(ctx, args.token);
    const key = cleanAttemptKey(args.attemptKey);
    const attempt = await readOnlineAttempt(ctx, key);
    if (!attempt || attempt.orderId !== order._id || attempt.method !== 'transfer') {
      refuse('attempt_missing', 'This payment was not found.');
    }
    return publicTransferView(await markOrderTransferSent(ctx, key));
  },
});

// --- Safe conditional fallback: prove cancel at provider (or unsent transfer) before unlocking the bill ---

export const openAttemptCancelWork = internalQuery({
  args: { token: v.string(), attemptKey: v.string() },
  returns: v.union(
    v.object({ kind: v.literal('already_closed') }),
    v.object({ kind: v.literal('busy') }),
    v.object({ kind: v.literal('transfer'), attemptKey: v.string() }),
    v.object({
      kind: v.literal('gateway'),
      attemptKey: v.string(),
      providerId: v.string(),
      accountId: v.union(v.string(), v.null()),
      providerObjectId: v.string(),
      cancelKey: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const { order } = await requireBillPayGrant(ctx, args.token);
    const key = cleanAttemptKey(args.attemptKey);
    const attempt = await readOnlineAttempt(ctx, key);
    if (!attempt || attempt.orderId !== order._id) return { kind: 'already_closed' as const };
    if (!OPEN_STATES.has(attempt.state)) return { kind: 'already_closed' as const };
    if (attempt.method === 'transfer') {
      const check = attempt.transferCheckId ? await ctx.db.get(attempt.transferCheckId) : null;
      if (!check || check.state === 'closed') return { kind: 'already_closed' as const };
      if (check.state !== 'reserved') return { kind: 'busy' as const };
      return { kind: 'transfer' as const, attemptKey: attempt.attemptKey };
    }
    if (attempt.state !== 'presented' || !attempt.providerId || !attempt.providerObjectId) {
      return { kind: 'busy' as const };
    }
    return {
      kind: 'gateway' as const,
      attemptKey: attempt.attemptKey,
      providerId: attempt.providerId,
      accountId: attempt.providerRequest?.input.accountId ?? null,
      providerObjectId: attempt.providerObjectId,
      cancelKey: `${attempt.providerRequest?.input.obligation.kind ?? 'order'}-attempt:${attempt.attemptKey}:cancel`,
    };
  },
});

export const releaseUnsentTransfer = internalMutation({
  args: { token: v.string(), attemptKey: v.string() },
  returns: v.union(v.literal('released'), v.literal('already_closed'), v.literal('busy')),
  handler: async (ctx, args) => {
    const { order } = await requireBillPayGrant(ctx, args.token);
    const key = cleanAttemptKey(args.attemptKey);
    const attempt = await readOnlineAttempt(ctx, key);
    if (!attempt || attempt.orderId !== order._id || attempt.method !== 'transfer') return 'already_closed';
    if (!OPEN_STATES.has(attempt.state)) return 'already_closed';
    const check = attempt.transferCheckId ? await ctx.db.get(attempt.transferCheckId) : null;
    if (!check || check.state === 'closed') {
      await closeOnlineAttemptUnpaid(ctx, key, 'transfer_card_chosen');
      return 'released';
    }
    if (check.state !== 'reserved') return 'busy';
    await cancelUnsentOrderTransferCheck(ctx, check);
    await closeOnlineAttemptUnpaid(ctx, key, 'transfer_card_chosen');
    return 'released';
  },
});

export const finishSwitchedCancel = internalMutation({
  args: { attemptKey: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { attemptKey }) => await closeOnlineAttemptUnpaid(ctx, attemptKey, 'switched_method'),
});

/**
 * Releases an open embedded QR or unsent transfer so the guest can pick another available method.
 * For a gateway QR, cancels at the provider first and never unlocks the bill if money is already
 * captured, processing, or unproven. For a submitted transfer, never unlocks.
 */
export const cancelOpenAttempt = publicAction({
  reason: 'Private guest pay page (W1b-3): validates bill_pay grant and proves provider cancellation (or unsent transfer) before unlocking the bill to switch methods.',
  args: { token: v.string(), attemptKey: v.string() },
  returns: v.object({ status: v.union(v.literal('released'), v.literal('already_closed'), v.literal('busy')) }),
  handler: async (ctx, args): Promise<{ status: 'released' | 'already_closed' | 'busy' }> => {
    const work = await ctx.runQuery(internal.pos.guestPay.openAttemptCancelWork, args);
    if (work.kind === 'already_closed') return { status: 'already_closed' };
    if (work.kind === 'busy') return { status: 'busy' };
    if (work.kind === 'transfer') {
      const status = await ctx.runMutation(internal.pos.guestPay.releaseUnsentTransfer, args);
      return { status };
    }
    const gateway = await gatewayFor(work.providerId);
    const sameAccount = gateway && (!work.accountId || gateway.identity().accountId === work.accountId);
    if (!gateway || !sameAccount) return { status: 'busy' };
    const ref = { providerObjectId: work.providerObjectId };
    let lookup: LookupOutcome = await gateway.lookup(ref);
    let cancel: CancelOutcome | undefined;
    if (lookup.kind === 'found' && lookup.status.kind === 'open') {
      cancel = await gateway.cancel(ref, work.cancelKey);
      if (cancel.kind === 'canceled') {
        await ctx.runMutation(internal.pos.guestPay.finishSwitchedCancel, { attemptKey: work.attemptKey });
        return { status: 'released' };
      }
      if (cancel.kind === 'already_captured' || cancel.kind === 'processing') {
        lookup = await gateway.lookup(ref);
      }
    }
    await ctx.runMutation(internal.pos.onlinePayments.applyAttemptStatus, {
      attemptKey: work.attemptKey,
      lookup,
      ...(cancel ? { cancel } : {}),
    });
    if (lookup.kind === 'found' && lookup.status.kind === 'closed_unpaid') return { status: 'released' };
    return { status: 'busy' };
  },
});

// --- Maintenance & operator levers (self-chaining, bounded batches of 200) ---

/** Deletes expired `guestPayGrants` rows (already refused like any wrong link). WIRE-2 schedules daily. */
export const purgeExpiredPayGrants = internalMutation({
  args: {},
  returns: v.object({ deleted: v.number() }),
  handler: async (ctx): Promise<{ deleted: number }> => {
    const expired = await ctx.db.query('guestPayGrants').withIndex('by_expiresAt', q => q.lte('expiresAt', Date.now())).take(PURGE_BATCH);
    for (const grant of expired) await ctx.db.delete(grant._id);
    if (expired.length === PURGE_BATCH) await ctx.scheduler.runAfter(0, internal.pos.guestPay.purgeExpiredPayGrants, {});
    return { deleted: expired.length };
  },
});

/** Operator incident lever: revokes all live pay grants for one order (paged per scope), or every live grant in chained batches of 200. */
export const revokePayGrants = internalMutation({
  args: {
    orderId: v.optional(v.id('orders')),
    scope: v.optional(guestPayGrantScope),
    since: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({ revoked: v.number() }),
  handler: async (ctx, args): Promise<{ revoked: number }> => {
    const now = Date.now();
    if (args.orderId) {
      const scopes: readonly GuestPayGrantScope[] = args.scope ? [args.scope] : ['bill_pay', 'provider_return'];
      let revoked = 0;
      for (const scope of scopes) {
        const result = await revokeOrderPayGrants(ctx, args.orderId, scope, 'revoked', now, args.scope ? (args.cursor ?? null) : null);
        revoked += result.closed;
        if (result.continueCursor) {
          await ctx.scheduler.runAfter(0, internal.pos.guestPay.revokePayGrants, {
            orderId: args.orderId,
            scope,
            cursor: result.continueCursor,
          });
        }
      }
      return { revoked };
    }
    const since = args.since ?? now;
    const page = await ctx.db.query('guestPayGrants').withIndex('by_expiresAt', q => q.gt('expiresAt', since))
      .paginate({ cursor: args.cursor ?? null, numItems: PURGE_BATCH });
    let revoked = 0;
    for (const grant of page.page) {
      if (grant.revokedAt !== undefined) continue;
      await ctx.db.patch(grant._id, { revokedAt: now, revokedReason: 'revoked' });
      revoked += 1;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.pos.guestPay.revokePayGrants, { since, cursor: page.continueCursor });
    return { revoked };
  },
});
