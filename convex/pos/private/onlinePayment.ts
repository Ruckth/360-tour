import { ConvexError, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { guestCheckView, MAX_ORDER_TRANSFER_MINOR, reserveOrderTransferCheck, submitOrderTransferCheck, transferSetup, transferSubjectOf } from '../../bookings/model';
import { assertVisitReturnAvailable } from '../../services/model';
import { embeddedPromptPayReadiness, promptPayReadiness, readGuestPayments, stripeConfigKey } from '../../settings/model';
import { onlineRangeMinimum } from '../../shared/rangedPrice';
import { orderSellingBranch } from '../../shared/branchTypes';
import { attemptKey as cleanAttemptKey } from '../../shared/bookingMoney';
import type { guestPayMethod, guestSaleSource, payMode, SaleOrigin } from '../../shared/financeValidators';
import { MESSAGE_LANGUAGES } from '../../shared/guestProfileOptions';
import { orderTotals } from '../../shared/orderMath';
import { assertCatalogueCollection } from './catalogueCollection';
import { orderDirectPanels } from './directPanels';
import { MAX_LINES } from './orderLines';
import { isOpenOrder } from './orderLinks';
import { assertOrderCouponAdmitted, isSourceRow, sourceIssue } from './orderModel';
import { claimOrderOnline, releaseOrderClaim } from './orderPaymentClaim';
import { assertCurrentPaymentSource, checkPaymentTotals, isCommerceLine } from './paymentReview';
import { findPaymentTill } from './tillPayments';
import { pendingApproval } from './staffApprovalState';
import { isRoomPaymentLine } from './stayPaymentRouting';

/**
 * W1b-1: a guest paying an order online. Admission freezes the server's own amount (integer minor
 * units), takes the order's one payment claim and persists the trusted origin, locale and source.
 * The `guestOrderPay` switch gates admission only: attempts already started still move through
 * their states, finish (finalizeOrderPayment.ts), refund or close after it is turned off.
 * Endpoints (W1b-2/W1b-3) authorize the guest and call these helpers.
 */

type Attempt = Doc<'onlinePaymentAttempts'>;
export type GuestPayChoice = { method: Infer<typeof guestPayMethod>; providerId: string | null; mode: Infer<typeof payMode> };

function refuse(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

export async function readOnlineAttempt(ctx: QueryCtx, attemptKey: string) {
  return await ctx.db.query('onlinePaymentAttempts').withIndex('by_attemptKey', q => q.eq('attemptKey', attemptKey)).unique();
}

/**
 * Why a row cannot be paid online yet, or null. Stay charges wait for the stay claim (W6b); goods,
 * packages, vouchers, credit top-ups, memberships and covered visits need their own owners' rules.
 */
export function guestLineProblem(line: Doc<'orderLines'>) {
  if (isRoomPaymentLine(line) || line.bookingId) return 'room_needs_stay_pay' as const;
  if (isCommerceLine(line) || line.topUp || line.membershipPlanId || line.coverage) return 'item_not_online' as const;
  return null;
}

/**
 * A till has a direct pay panel open on this order. Any open registration counts, with or without an
 * instruction: a panel being checked, holding a stay, or opened after the cutover started may already
 * have taken cash or card, so the desk and a guest never collect the same bill at once.
 */
export async function openDeskInstruction(ctx: QueryCtx, orderId: Id<'orders'>) {
  return (await orderDirectPanels(ctx, orderId, await findPaymentTill(ctx), 'all')).length > 0;
}

/** The caller's source must be the one admitted with the attempt. */
export function sameSource(a: Infer<typeof guestSaleSource>, b: Infer<typeof guestSaleSource>) {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'villa_menu' && b.kind === 'villa_menu') return a.tripBookingId === b.tripBookingId;
  if (a.kind === 'gift' && b.kind === 'gift') return a.offerVersion === b.offerVersion && a.giftOrderKey === b.giftOrderKey;
  return true;
}

/**
 * The bill's rows as a guest may pay them now, as the till would settle them: every row (no more than
 * an order holds) in the bill's currency and payable online, current source prices, no ranged walk-in
 * row, no visit with a return in progress, and a payer that still exists unmerged. Admission refuses
 * on these and settlement turns them into a refund, so posting never fails after money was taken.
 */
export async function guestPayableLines(ctx: QueryCtx, order: Doc<'orders'>) {
  const lines = await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(MAX_LINES + 1);
  if (!lines.length) refuse('order_unavailable', 'This bill has nothing to pay.');
  if (lines.length > MAX_LINES) refuse('order_limit', 'This bill can only be paid at the front desk.');
  if (lines.some(line => line.currency !== order.currency)) refuse('order_unavailable', 'This bill can only be paid at the front desk.');
  const problem = lines.map(guestLineProblem).find(Boolean);
  if (problem === 'room_needs_stay_pay') refuse(problem, 'Pay for the stay on its own pay page.');
  if (problem) refuse(problem, 'Some items on this bill can only be paid at the front desk.');
  await assertCatalogueCollection(ctx, lines);
  for (const line of lines) {
    if (isSourceRow(line)) assertCurrentPaymentSource(await sourceIssue(ctx, line), line);
    if (line.appointmentId) assertVisitReturnAvailable(await ctx.db.get(line.appointmentId));
  }
  if (order.customerId) {
    const customer = await ctx.db.get(order.customerId);
    if (!customer || customer.mergedInto) refuse('order_unavailable', 'This bill is being updated. Try again shortly.');
  }
  return lines;
}

/**
 * Admits a guest's online payment of an order: one claim per bill, the amount from the server's own
 * totals. The same key replays the first attempt (also after the switch is turned off).
 */
export async function reserveOnlineAttempt(ctx: MutationCtx, input: {
  orderId: Id<'orders'>; attemptKey: string; choice: GuestPayChoice; saleOrigin: Exclude<SaleOrigin, 'staff'>;
  locale: string | undefined; source: Infer<typeof guestSaleSource>; holdUntil: number;
}): Promise<{ attempt: Attempt; replayed: boolean }> {
  const key = cleanAttemptKey(input.attemptKey);
  const { method, providerId, mode } = input.choice;
  const replay = await readOnlineAttempt(ctx, key);
  if (replay) {
    if (replay.orderId !== input.orderId || replay.method !== method || (replay.providerId ?? null) !== providerId || replay.mode !== mode ||
      replay.saleOrigin !== input.saleOrigin || !sameSource(replay.source, input.source)) {
      refuse('payment_key_conflict', 'This payment key was already used.');
    }
    return { attempt: replay, replayed: true };
  }
  if (!(await readGuestPayments(ctx)).guestOrderPay) refuse('guest_order_pay_off', 'Paying this bill online is switched off.');
  if ((method === 'transfer') !== (providerId === null) || providerId === '') refuse('invalid_choice', 'Choose a way to pay again.');
  if ((input.saleOrigin as SaleOrigin) === 'staff') refuse('invalid_origin', 'Staff take payment at the till.');
  const now = Date.now();
  if (!Number.isSafeInteger(input.holdUntil) || input.holdUntil <= now) refuse('invalid_hold', 'Start the payment again.');
  if (input.source.kind === 'villa_menu' && !await ctx.db.get(input.source.tripBookingId)) refuse('order_unavailable', 'This bill is no longer available.');

  const order = await ctx.db.get(input.orderId);
  if (!order || !isOpenOrder(order)) refuse('order_unavailable', 'This bill is no longer available.');
  if (order.activeOnlineAttemptId) refuse('payment_in_progress', 'A payment for this bill is already in progress.');
  if (order.activeAttemptId || await openDeskInstruction(ctx, order._id)) refuse('desk_collecting', 'The front desk is taking payment for this bill.');
  if (await pendingApproval(ctx, order._id)) refuse('order_unavailable', 'This bill is being changed. Try again shortly.');
  await assertOrderCouponAdmitted(ctx, order);
  const lines = await guestPayableLines(ctx, order);
  const { due } = await checkPaymentTotals(ctx, order, lines, { revision: order.revision, due: orderTotals(lines).due }, true);
  if (!Number.isSafeInteger(due) || due <= 0) refuse('nothing_due', 'This bill has nothing to pay.');

  const guestLocale = MESSAGE_LANGUAGES.find(language => language === input.locale) ?? 'en';
  const branchId = orderSellingBranch(order);
  const fields = {
    orderId: order._id, attemptKey: key, method, ...(providerId ? { providerId } : {}), mode, state: 'reserved' as const,
    ...(branchId ? { branchId } : {}), saleOrigin: input.saleOrigin, guestLocale, source: input.source,
    quote: { revision: order.revision, amountMinor: due, currency: order.currency }, holdUntil: input.holdUntil,
    createdAt: now, updatedAt: now,
  };
  const id = await ctx.db.insert('onlinePaymentAttempts', fields);
  await claimOrderOnline(ctx, order, id);
  // A staff desk bill keeps its origin; a guest's own sale records where it started.
  const guestSale = input.source.kind !== 'desk_bill' && order.saleOrigin === undefined;
  await ctx.db.patch(order._id, {
    guestLocale, ...(guestSale ? { saleOrigin: input.saleOrigin, guestSource: input.source } : {}),
    ...(guestSale && input.source.kind === 'villa_menu' ? { tripBookingId: input.source.tripBookingId } : {}),
  });
  return { attempt: { ...fields, _id: id, _creationTime: now }, replayed: false };
}

const OPEN_STATES: ReadonlySet<Attempt['state']> = new Set(['reserved', 'presented', 'processing', 'recovery']);

async function openAttempt(ctx: MutationCtx, attemptKey: string) {
  const attempt = await readOnlineAttempt(ctx, attemptKey);
  if (!attempt) refuse('attempt_missing', 'This payment was not found.');
  return OPEN_STATES.has(attempt.state) ? attempt : null;
}

/** The guest was shown the provider's page, QR or our transfer details. A different reference is refused. */
export async function noteOnlineAttemptPresented(ctx: MutationCtx, attemptKey: string, refs: { providerObjectId?: string; transferCheckId?: Id<'guestTransferChecks'> }) {
  const attempt = await openAttempt(ctx, attemptKey);
  if (!attempt) return null;
  if ((refs.providerObjectId && attempt.providerObjectId && attempt.providerObjectId !== refs.providerObjectId) ||
    (refs.transferCheckId && attempt.transferCheckId && attempt.transferCheckId !== refs.transferCheckId)) {
    refuse('payment_reference_conflict', 'This payment already has another reference.');
  }
  await ctx.db.patch(attempt._id, {
    ...(refs.providerObjectId ? { providerObjectId: refs.providerObjectId } : {}), ...(refs.transferCheckId ? { transferCheckId: refs.transferCheckId } : {}),
    ...(attempt.state === 'reserved' ? { state: 'presented' as const } : {}), updatedAt: Date.now(),
  });
  return attempt._id;
}

/** Money may be on its way (processing) or the outcome is unknown (recovery): the bill stays locked. */
export async function noteOnlineAttemptPending(ctx: MutationCtx, attemptKey: string, state: 'processing' | 'recovery', nextCheckAt?: number) {
  const attempt = await openAttempt(ctx, attemptKey);
  if (!attempt) return null;
  await ctx.db.patch(attempt._id, { state, ...(nextCheckAt !== undefined ? { nextCheckAt } : {}), updatedAt: Date.now() });
  return attempt._id;
}

/**
 * The provider proved no money can arrive (closed unpaid or cancelled), or staff closed the attempt
 * under the late-money policy: the claim is released, compare-and-release. Finished attempts are kept.
 */
export async function closeOnlineAttemptUnpaid(ctx: MutationCtx, attemptKey: string, reason: string) {
  const attempt = await openAttempt(ctx, attemptKey);
  if (!attempt) return false;
  await ctx.db.patch(attempt._id, { state: 'closed_unpaid', closedReason: reason, updatedAt: Date.now() });
  await releaseOrderClaim(ctx, attempt.orderId, attempt._id);
  return true;
}

// --- W1b-2: which ways to pay a bill offers, and the transfer rail for bills ---

/** Stripe's limits on a Thai account: Thai QR ฿10 to ฿999,999.99; card from the currency minimum to the same ceiling. */
const PROMPTPAY_MIN_MINOR = 1_000;
const GATEWAY_MAX_MINOR = 99_999_999;

/** The payer's verified contact: the bill's own customer, never a typed or matched one. */
async function billPayer(ctx: QueryCtx, order: Doc<'orders'>) {
  const payer = order.customerId ? await ctx.db.get(order.customerId) : null;
  return payer && !payer.mergedInto && (payer.emailNormalized || payer.phoneDigits) ? payer : null;
}

/**
 * The ways this bill can be paid online now, decided on the server per method and mode: transfer
 * with the account saved and its switch on (and a payer to hold one transfer per guest), card and
 * hosted Thai QR when Stripe is set up (Thai QR only once proven, or on the switching owner's own
 * bill during its trial), and our own Thai QR screen with its own switch and proof. Nothing shows
 * while `guestOrderPay` is off.
 */
export async function orderPayChoices(ctx: QueryCtx, order: Doc<'orders'>, amountMinor: number): Promise<GuestPayChoice[]> {
  const settings = await readGuestPayments(ctx);
  if (!settings.guestOrderPay || !Number.isSafeInteger(amountMinor) || amountMinor < 1) return [];
  const choices: GuestPayChoice[] = [];
  const thb = order.currency === 'THB';
  const payer = await billPayer(ctx, order);
  const email = payer?.emailNormalized ?? null;
  if (thb && payer && amountMinor <= MAX_ORDER_TRANSFER_MINOR) {
    // The saved account is the default branch's (Wave 1): another branch's bill is not offered transfer.
    const setup = await transferSetup(ctx, { forOrder: true });
    const branchId = orderSellingBranch(order);
    if (!('blocker' in setup) && (!branchId || branchId === setup.branchId)) choices.push({ method: 'transfer', providerId: null, mode: 'embedded' });
  }
  const configKey = await stripeConfigKey();
  if (!configKey) return choices;
  const cardMinimum = onlineRangeMinimum(order.currency);
  if (cardMinimum !== undefined && amountMinor >= cardMinimum && amountMinor <= GATEWAY_MAX_MINOR) choices.push({ method: 'card', providerId: 'stripe', mode: 'hosted' });
  if (thb && amountMinor >= PROMPTPAY_MIN_MINOR && amountMinor <= GATEWAY_MAX_MINOR) {
    const hosted = promptPayReadiness(settings, configKey);
    if (hosted === 'on' || hosted === 'trial' && email && email === settings.stripePromptPayTrialEmail) choices.push({ method: 'promptpay', providerId: 'stripe', mode: 'hosted' });
    const embedded = embeddedPromptPayReadiness(settings, configKey);
    if (email && (embedded === 'on' || embedded === 'trial' && email === settings.stripeEmbeddedPromptPayTrialEmail)) {
      choices.push({ method: 'promptpay', providerId: 'stripe', mode: 'embedded' });
    }
  }
  return choices;
}

/** A new attempt's way to pay must be one the bill offers now; a replay keeps what it started with. */
export async function assertChoiceOffered(ctx: QueryCtx, attempt: Attempt, choice: GuestPayChoice) {
  const order = (await ctx.db.get(attempt.orderId))!;
  const offered = await orderPayChoices(ctx, order, attempt.quote.amountMinor);
  if (!offered.some(entry => entry.method === choice.method && entry.providerId === choice.providerId && entry.mode === choice.mode)) {
    refuse('method_unavailable', 'This way to pay is not available for this bill. Choose another.');
  }
}

/** The payer's email for a provider that needs one (embedded Thai QR), from the bill's own customer. */
export async function payerEmail(ctx: QueryCtx, orderId: Id<'orders'>) {
  const order = await ctx.db.get(orderId);
  return order ? (await billPayer(ctx, order))?.emailNormalized ?? undefined : undefined;
}

/** An unsent transfer holds the bill this long; "I've sent it" then holds it for the staff check window. */
export const ORDER_TRANSFER_CLAIM_MS = 60 * 60_000;

/**
 * W1b-2: a guest pays a bill by bank transfer. No gateway: the attempt's claim holds the bill and a
 * transfer check carries the exact amount and a reference; staff confirm the credit in the till
 * (pos/commands/settleOrder settleTransferCheck), which posts it through finishPaidOrder. The same
 * attempt key returns the same check. Callers authorize the guest (W1b-3 pay grants).
 */
export async function startOrderTransfer(ctx: MutationCtx, input: {
  orderId: Id<'orders'>; attemptKey: string; saleOrigin: Exclude<SaleOrigin, 'staff'>; locale: string | undefined; source: Infer<typeof guestSaleSource>;
}) {
  const choice: GuestPayChoice = { method: 'transfer', providerId: null, mode: 'embedded' };
  const { attempt, replayed } = await reserveOnlineAttempt(ctx, { ...input, choice, holdUntil: Date.now() + ORDER_TRANSFER_CLAIM_MS });
  if (!replayed) await assertChoiceOffered(ctx, attempt, choice);
  if (attempt.transferCheckId) return await guestCheckView(ctx, (await ctx.db.get(attempt.transferCheckId))!);
  if (attempt.state !== 'reserved') refuse('attempt_closed', 'This payment has ended. Start again.');
  const payer = await billPayer(ctx, (await ctx.db.get(attempt.orderId))!);
  if (!payer) refuse('payer_missing', 'Bank transfer is not available for this bill.');
  const check = await reserveOrderTransferCheck(ctx, {
    orderId: attempt.orderId, attemptKey: attempt.attemptKey, amountMinor: attempt.quote.amountMinor, currency: attempt.quote.currency,
    revision: attempt.quote.revision, dueAt: attempt.holdUntil, branchId: attempt.branchId,
    subjectHash: await transferSubjectOf({ email: payer.emailNormalized, phoneDigits: payer.phoneDigits }),
  });
  await noteOnlineAttemptPresented(ctx, attempt.attemptKey, { transferCheckId: check._id });
  return await guestCheckView(ctx, check);
}

/** "I've sent it" on a bill's transfer: the check window starts once and holds the bill until staff decide. */
export async function markOrderTransferSent(ctx: MutationCtx, attemptKey: string) {
  const attempt = await readOnlineAttempt(ctx, cleanAttemptKey(attemptKey));
  const check = attempt?.transferCheckId ? await ctx.db.get(attempt.transferCheckId) : null;
  if (!attempt || !check) refuse('attempt_missing', 'This payment was not found.');
  return await guestCheckView(ctx, await submitOrderTransferCheck(ctx, check));
}
