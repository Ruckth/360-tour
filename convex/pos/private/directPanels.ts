// invariant-only: plain Errors here are invariants: callers treat ConvexError as a refusal and must not swallow these. User-facing refusals use shared/refuse.
import { assertCatalogueCollection } from './catalogueCollection';
import { assertNoLiveCheckout } from '../../shared/bookingMoney';
import { openOrderCharging } from './orderLinks';
import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readRangeWithinBudget, reserveWrites } from '../../lib/readBudget';
import { sha256 } from '../../shared/displayTokens';
import { bookingBalance, MAX_TENDERS } from '../../shared/orderMath';
import { findDevicePaymentTill, findPaymentTill, patchPaymentTill, paymentEvidence, paymentGet, readPaymentRows, validPaymentDeviceKey } from './tillPayments';
import { markOrderChaseStale } from './customerChaseQueue';
import { assertNoOnlinePayment } from './orderPaymentClaim';

/*
 * The direct panel's registry during the payments rollout (v27 Rollout gate). A registration
 * belongs to one cashier on one till and tab, like an attempt, and keeps the instruction its panel
 * last showed. From the cutover's first pause on, a reopened panel can only record exactly that
 * instruction; anything else is a manager's reconciliation.
 */

export const DIRECT_PANEL_PAGE_SIZE = 100;
/** A direct panel open longer than a shift is shown to managers as stale; it is never released by age. */
export const DIRECT_PANEL_STALE_MS = 12 * 60 * 60 * 1000;
/** Open registrations read for one order: this cashier's tabs and any other cashier's. */
const ORDER_PANEL_LIMIT = 16;

/** What the panel shows staff to collect: each tender's method and amount, against the order it reviewed. */
export const directInstructionArgs = v.object({
  revision: v.number(),
  due: v.number(),
  tenders: v.array(v.object({
    method: v.union(v.literal('cash'), v.literal('promptpay'), v.literal('card'), v.literal('transfer')), amount: v.number(),
  })),
});
export const directInstruction = v.object({
  ...directInstructionArgs.fields,
  at: v.number(),
  /** Retired: written by older panels, no longer read or written. Drop on the next data wipe. */
  admittedCoupon: v.optional(v.object({ couponId: v.id('coupons'), couponVersion: v.number() })),
});
export type DirectInstruction = Infer<typeof directInstruction>;
type InstructionArgs = Infer<typeof directInstructionArgs>;

export const directPanelFields = {
  tillId: v.id('tills'), panelKey: v.string(), orderId: v.id('orders'),
  actor: v.string(), openedAt: v.number(),
  /** SHA-256 of the tab key: another tab of the same browser is another operator. */
  ownerTab: v.optional(v.string()),
  /** The cashier's email, which the receipt names (orders.paidBy). */
  actorEmail: v.optional(v.string()),
  instruction: v.optional(directInstruction),
  /** Reopened after the cutover started: its instruction may have been paid, so it is checked first. */
  checking: v.optional(v.boolean()),
  /** Unreleased stay payment, including when the till is changing its instruction. */
  stayCollection: v.optional(v.union(v.literal(true), v.array(v.id('bookings')))),
  /** The booking payment confirmation email choice the panel last showed, kept for a reopened panel. */
  notifyGuest: v.optional(v.boolean()),
  /**
   * Bumped by every change to the instruction, the checked state or the owner, so a manager's
   * review of this registration is refused once the till changes it (absent: 0).
   */
  revision: v.optional(v.number()),
};

type ListedPanel = NonNullable<NonNullable<Doc<'tills'>['paymentRollout']>['panels']>[number];
export type DirectPanel = Doc<'directPaymentPanels'> | (ListedPanel & { tillId: Id<'tills'>; listed: true });
export type PanelOwner = { actor: string; tillId?: Id<'tills'>; tab?: string };

export function assertInstruction(instruction: InstructionArgs) {
  const { tenders, due, revision } = instruction;
  const integer = (n: number) => Number.isSafeInteger(n) && n >= 0;
  const sum = tenders.reduce((total, tender) => total + tender.amount, 0);
  if (!integer(due) || !Number.isSafeInteger(revision) || tenders.length > MAX_TENDERS || !tenders.every(tender => integer(tender.amount)) || sum !== due) {
    throw new Error('Invalid payment instruction');
  }
}

/**
 * The till a direct panel request names. A device's own till needs its device key; without one,
 * only the shared default till.
 */
export async function directPanelTill(ctx: QueryCtx, { deviceKey, tillId }: { deviceKey?: string; tillId?: Id<'tills'> }) {
  if (deviceKey !== undefined) return validPaymentDeviceKey(deviceKey) ? await findDevicePaymentTill(ctx, deviceKey) : undefined;
  const till = await findPaymentTill(ctx, tillId);
  return till?.key === 'payment' ? undefined : till;
}

export async function panelOwner(actor: string, till: Doc<'tills'> | undefined, tabKey: string | undefined): Promise<PanelOwner> {
  return { actor, tillId: till?._id, ...(validPaymentDeviceKey(tabKey) ? { tab: await sha256(tabKey) } : {}) };
}

/** The registration's review revision: a pre-ledger or older row is 0. */
export const panelRevision = (panel: DirectPanel) => ('revision' in panel ? panel.revision : undefined) ?? 0;

/**
 * Which registration this is: a ledger row's id (unique even if its key is deleted and reused in
 * the same millisecond), or a pre-ledger entry's opening. A manager's review names it, so a stale
 * review never resolves a replacement registered under the same key at the same revision.
 */
export const panelInstanceId = (panel: DirectPanel) => 'listed' in panel ? `listed:${panel.openedAt}:${panel.panelKey}` : String(panel._id);

export function ownsPanel(panel: DirectPanel, owner: PanelOwner) {
  return panel.actor === owner.actor && panel.tillId === owner.tillId &&
    ('ownerTab' in panel ? panel.ownerTab : undefined) === owner.tab;
}

/** The registration under `panelKey` on this till, including the till's pre-ledger list. */
export async function findDirectPanel(ctx: QueryCtx, till: Doc<'tills'>, panelKey: string): Promise<DirectPanel | undefined> {
  const [panel] = await readPaymentRows(ctx, () => ctx.db.query('directPaymentPanels')
    .withIndex('by_tillId_and_panelKey', q => q.eq('tillId', till._id).eq('panelKey', panelKey)).take(1));
  if (panel) return panel;
  const listed = till.paymentRollout?.panels?.find(open => open.panelKey === panelKey);
  return listed ? { ...listed, tillId: till._id, listed: true } : undefined;
}

/**
 * Whether Checkout checks a direct payment before taking another on the order: from the cutover's
 * start any registered panel may already have been paid, so its owner checks it first
 * (openDirectPanel `previous.check`, and the panel is marked `checking`) and every other till sees it
 * in progress elsewhere. The Customers Unpaid amount leaves such a bill out.
 */
export function directPanelsHold(cutoverStarted: boolean, panels: readonly DirectPanel[]) {
  return cutoverStarted && panels.length > 0;
}

/** Collection decisions read every open registration within the transaction budget. Status displays can use a sample. */
export async function orderDirectPanels(ctx: QueryCtx, orderId: Id<'orders'>, till?: Doc<'tills'>, scope: 'sample' | 'all' = 'sample'): Promise<DirectPanel[]> {
  const range = ctx.db.query('directPaymentPanels').withIndex('by_orderId_and_actor', q => q.eq('orderId', orderId));
  const rows: DirectPanel[] = scope === 'all' ? await readRangeWithinBudget(ctx, range)
    : [...await readPaymentRows(ctx, () => range.take(ORDER_PANEL_LIMIT))];
  for (const listed of till?.paymentRollout?.panels ?? []) {
    if (listed.orderId === orderId) rows.push({ ...listed, tillId: till!._id, listed: true });
  }
  return rows;
}

/** Idle split panels can coexist. Only the registration that saved a stay instruction can collect it. */
export function stayCollectionPanel(panels: DirectPanel[]) {
  const holders = panels.filter(panel => !('listed' in panel) && (panel.stayCollection === true || Boolean(panel.stayCollection?.length)));
  if (holders.length > 1) throw new ConvexError('Reconcile the conflicting stay payment instructions for this order.');
  return holders[0];
}

async function hasUnresolvedDirectCollection(ctx: QueryCtx, orderId: Id<'orders'>, bookingId: Id<'bookings'>) {
  const panels = await orderDirectPanels(ctx, orderId, await findPaymentTill(ctx));
  return panels.length >= ORDER_PANEL_LIMIT || panels.some(panel =>
    'listed' in panel || !Array.isArray(panel.stayCollection) || panel.stayCollection.includes(bookingId));
}

/** Older direct panels can have shown a payment without recording which stays it covered. Keep the source discoverable until checked. */
export async function assertStayRowsRemovable(ctx: QueryCtx, orderId: Id<'orders'>, lines: readonly Pick<Doc<'orderLines'>, 'bookingId'>[]) {
  if (!lines.some(line => line.bookingId)) return;
  const panels = await orderDirectPanels(ctx, orderId, await findPaymentTill(ctx));
  if (panels.length >= ORDER_PANEL_LIMIT || panels.some(panel => 'listed' in panel || !Array.isArray(panel.stayCollection))) {
    throw new ConvexError('Reconcile the open direct payment before removing this booking from the order.');
  }
}

const tenderKey = (tenders: readonly { method: string; amount: number }[]) =>
  tenders.map(({ method, amount }) => `${method}:${amount}`).sort().join(',');

/** Whether a payment is exactly the instruction: the same order revision and due, the same tenders (cash received aside). */
export function matchesInstruction(instruction: DirectInstruction | undefined, payment: InstructionArgs) {
  return instruction !== undefined && instruction.revision === payment.revision && instruction.due === payment.due &&
    tenderKey(instruction.tenders) === tenderKey(payment.tenders);
}

export async function registerDirectPanel(ctx: MutationCtx, panel: Omit<Doc<'directPaymentPanels'>, '_id' | '_creationTime'>) {
  reserveWrites(ctx, 1);
  await ctx.db.insert('directPaymentPanels', panel);
  await panelOrderChanged(ctx, panel.orderId);
}

/** Once the payments cutover started, an open pay panel holds its bill out of Unpaid: its payer's To chase row changes. */
async function panelOrderChanged(ctx: MutationCtx, orderId: Id<'orders'>) {
  await markOrderChaseStale(ctx, await ctx.db.get(orderId));
}

export async function patchDirectPanel(ctx: MutationCtx, id: Id<'directPaymentPanels'>, patch: Partial<Doc<'directPaymentPanels'>>) {
  reserveWrites(ctx, 1);
  await ctx.db.patch('directPaymentPanels', id, patch);
}

/** Removes one registration, from the ledger or from its till's pre-ledger list. */
export async function deleteDirectPanel(ctx: MutationCtx, panel: DirectPanel) {
  // Reconciled, closed or retired: the bill may count toward Unpaid again.
  await panelOrderChanged(ctx, panel.orderId);
  if (!('listed' in panel)) {
    reserveWrites(ctx, 1);
    await ctx.db.delete(panel._id);
    return;
  }
  const till = await findPaymentTill(ctx, panel.tillId);
  const panels = till?.paymentRollout?.panels;
  if (till && panels) await patchPaymentTill(ctx, till, { panels: panels.filter(open => open.panelKey !== panel.panelKey) });
}

/**
 * The registration a direct payment settles under: the one it names, else one being checked, else
 * this operator's only other one for the order (same till and tab).
 */
export function settlingPanel(mine: readonly DirectPanel[], panelKey: string | undefined) {
  return mine.find(panel => panel.panelKey === panelKey) ?? mine.find(panel => 'checking' in panel && panel.checking) ?? mine[0];
}

/**
 * A successful direct settlement releases the one registration it settled under and records it
 * on the receipt, so that receipt can never also account for another registration.
 */
export async function closeSettledDirectPanel(
  ctx: MutationCtx, orderId: Id<'orders'>, owner: PanelOwner, till: Doc<'tills'> | undefined, panelKey: string | undefined,
) {
  if (!owner.tillId) return;
  const panel = settlingPanel((await orderDirectPanels(ctx, orderId, till, 'all')).filter(open => ownsPanel(open, owner)), panelKey);
  if (!panel) return;
  await deleteDirectPanel(ctx, panel);
  await linkReceipt(ctx, orderId, panel, 'settlement');
}

/** Records on the receipt the one registration it accounts for. */
export async function linkReceipt(ctx: MutationCtx, orderId: Id<'orders'>, panel: DirectPanel, by: 'settlement' | 'manager') {
  reserveWrites(ctx, 1);
  await ctx.db.patch('orders', orderId, { directPanel: { tillId: panel.tillId, panelKey: panel.panelKey, by } });
}

/** A manager can reconcile as recorded only if the order has a receipt. */
export function directPanelSettled(order: Doc<'orders'> | undefined) {
  return order?.receiptNumber !== undefined && (order.status === 'paid' || order.status === 'void');
}

/**
 * Evidence that the order's receipt records this registration's instruction: its cashier issued
 * it, at the order revision the instruction reviewed, for exactly the instructed tenders (so the
 * same due). Another panel's receipt never resolves this one, and neither does one that already
 * accounts for a registration (receiptUsed). Cheap checks come first: only a candidate receipt
 * reads its payments.
 */
export async function receiptRecordsPanel(ctx: QueryCtx, panel: DirectPanel, order: Doc<'orders'> | undefined) {
  if (!order || !directPanelSettled(order) || !('instruction' in panel) || !panel.instruction || !panel.actorEmail) return false;
  if (order.paidBy !== panel.actorEmail || order.settleKey === undefined) return false;
  if (order.settledRevision === undefined || order.settledRevision !== panel.instruction.revision) return false;
  const payments = await readPaymentRows(ctx, () => ctx.db.query('orderPayments')
    .withIndex('by_orderId', q => q.eq('orderId', order._id)).take(MAX_TENDERS + 1));
  const recorded = payments.filter(payment => payment.idempotencyKey === order.settleKey && payment.method !== 'voucher')
    .map(payment => ({ method: payment.method, amount: payment.amount }));
  return tenderKey(recorded) === tenderKey(panel.instruction.tenders);
}

/** The receipt already accounts for a registration (the one that settled it, or an earlier Recorded). */
export const receiptUsed = (order: Doc<'orders'>) => order.directPanel !== undefined;

export async function directPanelPage(ctx: QueryCtx) {
  return await readPaymentRows(ctx, () => ctx.db.query('directPaymentPanels').take(DIRECT_PANEL_PAGE_SIZE));
}

/** Each pre-ledger panel with its order (at most 12 entries). */
export async function readDirectPanels(ctx: QueryCtx, till: Doc<'tills'>) {
  return await Promise.all((till.paymentRollout?.panels ?? []).map(async panel => {
    const [order] = await readPaymentRows(ctx, async () => {
      const found = await ctx.db.get('orders', panel.orderId);
      return found ? [found] : [];
    });
    return { panel, order };
  }));
}

const deskCollecting = 'The front desk is collecting this payment. Please check with the desk.';

async function assertDeskOrderReleased(ctx: QueryCtx, order: Doc<'orders'>, bookingId: Id<'bookings'>, source: 'charging' | 'reserved') {
  if (order.activeAttemptId) {
    const attempt = await paymentGet(ctx, order.activeAttemptId);
    if (!attempt || attempt.orderId !== order._id) throw new Error('The desk payment needs review.');
    // A swap can put an already collected tender toward a newly attached stay before recovery starts.
    if (source === 'charging' || !attempt.stayBookingIds || attempt.stayBookingIds.includes(bookingId)) {
      const evidence = await paymentEvidence(ctx, attempt);
      if (evidence.check.length || evidence.kept.length) throw new ConvexError(deskCollecting);
    }
  }
  if (await hasUnresolvedDirectCollection(ctx, order._id, bookingId)) throw new ConvexError(deskCollecting);
}

/** Read both new reservations and pre-existing open orders in the same transaction that opens Stripe. */
export async function assertDeskStayReleased(ctx: QueryCtx, booking: Doc<'bookings'>) {
  const charging = await openOrderCharging(ctx, { bookingId: booking._id });
  if (charging) await assertDeskOrderReleased(ctx, charging, booking._id, 'charging');
  if (booking.deskCollectionOrderId && booking.deskCollectionOrderId !== charging?._id) {
    const reserved = await paymentGet(ctx, booking.deskCollectionOrderId);
    if (reserved) await assertDeskOrderReleased(ctx, reserved, booking._id, 'reserved');
  }
}

async function reserveDeskStays(ctx: MutationCtx, stays: Doc<'bookings'>[], orderId: Id<'orders'>) {
  const changed = stays.filter(stay => stay.deskCollectionOrderId !== orderId);
  // Attempt commands return refusals to the till. Check every previous claim before writing any of them.
  for (const stay of changed) {
    if (!stay.deskCollectionOrderId) continue;
    const previous = await paymentGet(ctx, stay.deskCollectionOrderId);
    if (previous) await assertDeskOrderReleased(ctx, previous, stay._id, 'reserved');
  }
  reserveWrites(ctx, changed.length);
  for (const stay of changed) await ctx.db.patch(stay._id, { deskCollectionOrderId: orderId });
}

export async function reserveAttemptStays(ctx: MutationCtx, attempt: Doc<'paymentAttempts'>, stays: Doc<'bookings'>[]) {
  await reserveDeskStays(ctx, stays, attempt.orderId);
  // Keep unscoped historical attempts conservative across recovery.
  return attempt.stayBookingIds && [...new Set([...attempt.stayBookingIds, ...stays.map(stay => stay._id)])];
}

/** A direct till must save the booking claim before displaying an external collection instruction. */
export async function reserveDirectStayCollection(ctx: MutationCtx, order: Doc<'orders'>, instruction: { revision: number; due: number }, { catalogueInstructed = false } = {}) {
  assertNoOnlinePayment(order);
  if (order.revision !== instruction.revision || order.due !== instruction.due) throw new ConvexError('Review the current order before taking payment.');
  const lines = await readPaymentRows(ctx, () => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(101));
  if (lines.length > 100) throw new ConvexError('Split this order into smaller payments.');
  if (!catalogueInstructed) await assertCatalogueCollection(ctx, lines);
  const bookingIds = [...new Set(lines.flatMap(line => line.bookingId ? [line.bookingId] : []))];
  const stays = [];
  for (const id of bookingIds) {
    const stay = await paymentGet(ctx, id);
    if (!stay || stay.status === 'cancelled' || stay.paymentStatus === 'failed' || bookingBalance(stay).owed <= 0) throw new ConvexError('This booking is no longer payable.');
    assertNoLiveCheckout(stay);
    stays.push(stay);
  }
  await reserveDeskStays(ctx, stays, order._id);
  return bookingIds;
}
