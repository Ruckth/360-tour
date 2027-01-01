// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { useQuery, usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { FixtureProvider, pageOf } from "../support/convex-client";
import { gateResponse } from '../support/checkout-act';
import { createElement, useState, type ReactNode, type ReactElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OrderId, OrderView, RestoreReview } from '@/components/checkout/types';
import { createFixtureBackend, type CheckoutFixture } from '../support/checkout-backend';
import { CheckoutView } from '@/components/checkout/CheckoutView';
import { OrdersBrowser } from '@/components/checkout/OrderStrip';
import { DiscardOrderDialog, OrderLifecycle } from '@/components/checkout/OrderLifecycle';
import { Dialog } from '@/components/ui/dialog';
import { AppointmentFeeControls } from '@/components/admin/AppointmentFeeAction';
import { FinancialHistory } from '@/components/checkout/FinancialHistory';
import type { Doc, Id } from 'convex/_generated/dataModel';

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

vi.mock("@/platform/localized-navigation", () => ({ Link: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));

let root: Root, current: OrderView, review: RestoreReview | undefined;
const saved = 'fxbill000002' as OrderId;
const appt = 'fxappt000002' as Id<'appointments'>;
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('button')];
const button = (text: string) => buttons().find(b => (b.textContent?.trim() === text || (text === 'Cash' && b.textContent?.trim().startsWith('Cash ฿'))))!;
const click = (text: string) => act(async () => { expect(button(text), text).toBeTruthy(); button(text).click(); });
/** Discard in the open confirm. */
const confirmDiscard = async () => {
  const confirm = document.querySelector('[role="alertdialog"]')!;
  expect(confirm, 'discard confirm').toBeTruthy();
  expect(confirm.textContent).toContain('Discard order #1042?');
  await act(async () => [...confirm.querySelectorAll<HTMLButtonElement>('button')].find(b => /^(Discard|Retry discard)$/.test(b.textContent?.trim() ?? ''))!.click());
};
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
async function run<T>(promise: Promise<T>) { await tick(); return await promise; }
async function show(backend: CheckoutFixture, child: ReactElement) { await act(async () => root.render(createElement(FixtureProvider, { backend }, child))); }
function Probe({ id }: { id: OrderId }) {
  const view = useQuery(api.pos.orders.getOrder, { orderId: id }), check = useQuery(api.pos.orders.restoreCheck, { orderId: id });
  useEffect(() => { current = view!; review = check; });
  return null;
}
const probe = (backend: CheckoutFixture, id = saved) => show(backend, createElement(Probe, { id }));
function Harness({ id }: { id: OrderId }) { const [orderId, setOrderId] = useState<OrderId | null>(id); return createElement(CheckoutView, { orderId, onOrderChange: setOrderId, onPaid: vi.fn() }); }
const input = (selector: string, value: string) => act(async () => {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  Object.getOwnPropertyDescriptor(el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const expandHistory = async (title: string) => act(async () => {
  const summary = [...document.querySelectorAll("summary")].find(el => el.textContent === title)!;
  const details = summary.parentElement as HTMLDetailsElement;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
});
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); root = createRoot(document.body.appendChild(document.createElement('div'))); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('discards the open order from its ⋯ after a confirm naming it, and reopens retained rows read only', async () => {
  const backend = await createFixtureBackend();
  await show(backend, createElement(Harness, { id: saved }));
  const more = document.querySelector<HTMLButtonElement>('aside [aria-label="More order actions"]')!;
  await act(async () => { more.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); more.click(); });
  await tick();
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent === 'Discard order…')!;
  expect(item, 'Discard order… item').toBeTruthy();
  await act(async () => item.click());
  await confirmDiscard(); await tick();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.body.textContent).toContain('Read only');
  expect(document.body.textContent).toContain('Foot spa 45'); expect(document.body.textContent).toContain('Coconut water');
  expect(button('Cash')).toBeUndefined(); expect(button('Add booking').disabled).toBe(true);
  await expandHistory("History");
  expect(document.querySelector('[aria-label="Order history"]')!.textContent).toContain('Order discarded');
  await probe(backend); expect(current.order.customerId).toBe('fxcust000002'); expect(current.lines).toHaveLength(2);
  const denied = expect(backend.useActions().addItem({ orderId: saved, item: { kind: 'extra', name: 'Refused', price: 100 } })).rejects.toThrow('discarded'); await tick(); await denied;
});
it('retries a lost discard response with the identical key and revision', async () => {
  const backend = await createFixtureBackend(); const actions = backend.useActions(), original = actions.discardOrder;
  const discard = vi.spyOn(actions, 'discardOrder').mockImplementationOnce(async args => { await original(args); throw new Error('Response lost'); });
  await probe(backend); const view = current; const onClose = vi.fn();
  await show(backend, createElement(Dialog, { open: true }, createElement(DiscardOrderDialog, { view, onClose })));
  await confirmDiscard(); await tick();
  expect(document.body.textContent).toContain('Response lost'); expect(onClose).not.toHaveBeenCalled();
  await confirmDiscard(); await tick();
  expect(discard).toHaveBeenCalledTimes(2); expect(discard.mock.calls[1][0]).toEqual(discard.mock.calls[0][0]);
  expect(onClose).toHaveBeenCalledOnce();
  await probe(backend); expect(current.order.revision).toBe(3);
});
it('reviews source conflicts and explicitly restores without competing rows, preserving removal history and links', async () => {
  const backend = await createFixtureBackend(), actions = backend.useActions();
  const { orderId } = await run(actions.openOrderFor({ appointmentId: appt }));
  await run(actions.addItem({ orderId, item: { kind: 'extra', name: 'Keep me', price: 1000 } }));
  await probe(backend, orderId);
  await run(actions.discardOrder({ orderId, expectedRevision: current.order.revision, idempotencyKey: 'discard-source' }));
  const other = await run(actions.openOrderFor({ appointmentId: appt })); expect(other.orderId).not.toBe(orderId);
  const onOpen = vi.fn();
  await show(backend, createElement(OrderLifecycle, { orderId, onDone: vi.fn(), onPending: vi.fn(), onOpen }));
  expect(document.body.textContent).toContain('is now on Order');
  await click('Restore without 1 conflicting row'); await tick();
  await click('Open restored order'); expect(onOpen).toHaveBeenCalledWith(orderId);
  await probe(backend, orderId); expect(current.order.state).toBe('unpaid'); expect(current.lines.map(l => l.name)).toEqual(['Keep me']); expect(current.order.appointmentId).toBe(appt);
  let history: ReturnType<typeof usePaginatedQuery<typeof api.pos.orders.orderHistory>>;
  function HistoryProbe() { const page = usePaginatedQuery(api.pos.orders.orderHistory, { orderId }, { initialNumItems: 20 }); useEffect(() => { history = page; }); return null; }
  await show(backend, createElement(HistoryProbe)); expect(history!.results.some(r => r.kind === 'line_removed' && r.before)).toBe(true);
});
it('refuses an all-conflict restore and restores a source paid elsewhere as a retained warning that blocks payment', async () => {
  const backend = await createFixtureBackend(), actions = backend.useActions();
  const { orderId } = await run(actions.openOrderFor({ appointmentId: appt })); await probe(backend, orderId);
  await run(actions.discardOrder({ orderId, expectedRevision: current.order.revision, idempotencyKey: 'discard-paid-source' }));
  const other = await run(actions.openOrderFor({ appointmentId: appt }));
  await show(backend, createElement(OrderLifecycle, { orderId, onDone: vi.fn(), onPending: vi.fn(), onOpen: vi.fn() }));
  expect(document.body.textContent).toContain('Every row conflicts'); expect(button('Restore without 1 conflicting row').disabled).toBe(true);
  await probe(backend, other.orderId);
  await run(actions.takePayment({ orderId: other.orderId, expectedRevision: current.order.revision, expectedDue: 160000, idempotencyKey: 'paid-other-source', tenders: [{ method: 'card', amount: 160000 }] }));
  await probe(backend, orderId); expect(review!.blocking).toBe(0); expect(review!.conflicts.some(c => c.kind === 'settled')).toBe(true);
  await run(actions.restoreOrder({ orderId, expectedRevision: current.order.revision, idempotencyKey: 'restore-paid-source' }));
  await probe(backend, orderId); expect(current.lines).toHaveLength(1); expect(current.lines[0].sourceIssue?.kind).toBe('settled');
  await show(backend, createElement(Harness, { id: orderId })); expect(button('Cash').disabled).toBe(true);
});
it('shows archived and merged customer warnings during restore without deleting the identity link', async () => {
  const backend = await createFixtureBackend(), actions = backend.useActions();
  await run(actions.discardOrder({ orderId: saved, expectedRevision: 2, idempotencyKey: 'customer-discard' }));
  await run(actions.setCustomerArchived({ customerId: 'fxcust000002' as Id<'customers'>, expectedRevision: 0, archived: true }));
  await probe(backend); expect(review!.conflicts.some(c => c.kind === 'customer' && c.message.includes('archived'))).toBe(true);
  await run(actions.restoreOrder({ orderId: saved, expectedRevision: current.order.revision, idempotencyKey: 'customer-restore' }));
  await probe(backend); expect(current.order.customerId).toBe('fxcust000002');
});
const appointment = { _id: appt, status: 'no_show' as const, paymentStatus: 'unpaid' as const, price: 160000, currency: 'THB', revision: 0, start: Date.now(), confirmationCode: 'SVC-0002' };
it('adds an explicit labelled fee from the appointment, prevents repeated collection, and never attaches a no-show as service', async () => {
  const backend = await createFixtureBackend({ appointments: [{ appointmentId: appt, status: 'no_show' }] }); const actions = backend.useActions();
  const denied = expect(actions.openOrderFor({ appointmentId: appt })).rejects.toThrow('nothing left to pay'); await tick(); await denied;
  const pending = vi.fn();
  await show(backend, createElement(AppointmentFeeControls, { appointment, onPendingChange: pending }));
  await input('input[id^="fee-amount"]', '500'); await input('textarea', 'Guest did not attend');
  const fee = gateResponse(actions.addAppointmentFee);
  vi.spyOn(actions, 'addAppointmentFee').mockImplementationOnce(fee.write);
  await click('Add fee to checkout'); expect(button('Adding fee…').disabled).toBe(true); fee.release(); await tick();
  expect(pending.mock.calls).toEqual([[true], [false]]); expect(document.body.textContent).toContain('another fee cannot be collected');
  const href = document.querySelector<HTMLAnchorElement>('a')!.getAttribute('href')!; const orderId = href.split('order=')[1] as OrderId;
  await probe(backend, orderId); expect(current.lines[0]).toMatchObject({ kind: 'extra', feeAppointmentId: appt, unitPrice: 50000, qty: 1 });
  const rejected = expect(actions.addAppointmentFee({ appointmentId: appt, kind: 'no_show', amount: 50000 })).rejects.toThrow('already on'); await tick(); await rejected;
  await run(actions.takePayment({ orderId, expectedRevision: current.order.revision, expectedDue: 50000, idempotencyKey: 'pay-fee-01', tenders: [{ method: 'card', amount: 50000 }] }));
  const charged = expect(actions.addAppointmentFee({ appointmentId: appt, kind: 'no_show', amount: 50000 })).rejects.toThrow('charged'); await tick(); await charged;
  // Fee did not mark the appointment paid: this rejection still comes from its no-show status.
  const unchanged = expect(actions.openOrderFor({ appointmentId: appt })).rejects.toThrow('nothing left to pay'); await tick(); await unchanged;
});
it('requires whole-satang amount, reason and renewed review when appointment revision changes', async () => {
  const backend = await createFixtureBackend({ appointments: [{ appointmentId: appt, status: 'no_show' }] });
  await show(backend, createElement(AppointmentFeeControls, { appointment }));
  await input('input', '1601'); await input('textarea', 'No show'); expect(button('Add fee to checkout').disabled).toBe(true);
  await input('input', '0.001'); expect(button('Add fee to checkout').disabled).toBe(true);
  await input('input', '500'); expect(button('Add fee to checkout').disabled).toBe(false);
  await show(backend, createElement(AppointmentFeeControls, { appointment: { ...appointment, revision: 1, price: 40000 } }));
  expect(button('Add fee to checkout').disabled).toBe(true); await click('Review current appointment'); expect(button('Add fee to checkout').disabled).toBe(true);
});
it('counts the deposit held towards the fee, so the guest never pays more than the visit', async () => {
  const backend = await createFixtureBackend({ appointments: [{ appointmentId: appt, status: 'no_show' }] });
  await show(backend, createElement(AppointmentFeeControls, { appointment: { ...appointment, amountPaid: 60000, amountRefunded: 10000 } }));
  expect(document.body.textContent).toContain('Deposit held ฿500'); expect(document.body.textContent).toContain('at most ฿1,100');
  await input('textarea', 'No show'); await input('input', '1100.5'); expect(button('Add fee to checkout').disabled).toBe(true);
  await input('input', '1100'); expect(button('Add fee to checkout').disabled).toBe(false);
});
it('adds no fee when the deposit held is the whole price', async () => {
  const backend = await createFixtureBackend({ appointments: [{ appointmentId: appt, status: 'no_show' }] });
  await show(backend, createElement(AppointmentFeeControls, { appointment: { ...appointment, amountPaid: 160000 } }));
  expect(document.body.textContent).toContain('It covers the whole price'); expect(button('Add fee to checkout')).toBeUndefined();
});
it('pages financial ledgers beyond 20/50 and retries a failed continuation independently', async () => {
  const now = Date.now();
  const corrections: Doc<'orderCorrections'>[] = Array.from({ length: 61 }, (_, i) => ({ _id: `correction-${i}` as Id<'orderCorrections'>, _creationTime: i, orderId: saved, sequence: i + 1, kind: 'amended', reason: `Reason ${i + 1}`, actor: 'cashier@example.com', recordedAt: now + i, idempotencyKey: `history-${i}` }));
  const backend = await createFixtureBackend({ financialHistory: { corrections } });
  let down = false;
  // Older pages fail while the network is down.
  const undo = backend.override(api.pos.orderHistoryPages.corrections, (args, next) => {
    if (down && args.paginationOpts.cursor !== null) throw new Error('Network');
    return next(args);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await show(backend, createElement(FinancialHistory, { orderId: saved }));
  await expandHistory("History · all ledgers");
  const section = () => document.querySelector('[aria-label="Payment corrections"]')!;
  expect(section().textContent).toContain('#61'); expect(section().textContent).not.toContain('Reason 1Recorded');
  down = true;
  await click('Load older payment corrections'); expect(section().textContent).toContain("Couldn't load");
  down = false;
  await act(async () => { const details = document.querySelector('details')!; details.open = false; details.dispatchEvent(new Event('toggle')); });
  await expandHistory("History · all ledgers");
  expect(section().textContent).toContain("Couldn't load");
  await click('Try again');
  // Retry remount starts a new cursor, then can continue normally.
  undo();
  await show(backend, createElement(FinancialHistory, { orderId: saved }));
  await expandHistory("History · all ledgers");
  for (let i = 0; i < 3; i++) await click('Load older payment corrections');
  expect(section().querySelectorAll('li')).toHaveLength(61); expect(section().textContent).toContain('#1'); expect(button('Load older payment corrections')).toBeUndefined();
  expect(document.querySelector('[aria-label="All appointment refunds"]')!.textContent).toContain('No entries recorded');
});
it('retries a lost restore response with the identical revision and explicit row choice', async () => {
  const backend = await createFixtureBackend(), actions = backend.useActions();
  await run(actions.discardOrder({ orderId: saved, expectedRevision: 2, idempotencyKey: 'restore-retry-discard' }));
  const original = actions.restoreOrder;
  const restore = vi.spyOn(actions, 'restoreOrder').mockImplementationOnce(async args => { await original(args); throw new Error('Restore response lost'); });
  await show(backend, createElement(OrderLifecycle, { orderId: saved, onDone: vi.fn(), onPending: vi.fn(), onOpen: vi.fn() }));
  await click('Restore order'); await tick(); await click('Retry restore'); await tick();
  expect(restore.mock.calls[1][0]).toEqual(restore.mock.calls[0][0]); expect(document.body.textContent).toContain('restored. Review');
  await probe(backend); expect(current.order.revision).toBe(4); expect(current.lines).toHaveLength(2);
});
it('shows appointment refunds with source, provenance and net snapshot while paging audit past 50', async () => {
  const now = Date.now();
  const audits: Doc<'orderAudit'>[] = Array.from({ length: 61 }, (_, i) => ({ _id: `audit-${i}` as Id<'orderAudit'>, _creationTime: i, orderId: saved, at: now + i, kind: 'price_override', actor: 'cashier@example.com', note: `Activity ${i + 1}`, fromPrice: 10000, toPrice: 9000 }));
  const refunds: Doc<'appointmentRefunds'>[] = [{ _id: 'appointment-refund' as Id<'appointmentRefunds'>, _creationTime: now, orderId: saved, appointmentId: appt, amount: 5000, currency: 'THB', method: 'transfer', reason: 'Partial service return', recordedBy: 'cashier@example.com', recordedAt: now, effectiveAt: now - 1000, idempotencyKey: 'fixture-appointment-refund', netBefore: 10000, netAfter: 5000 }];
  const backend = await createFixtureBackend({ financialHistory: { audit: audits }, appointmentRefunds: refunds });
  await show(backend, createElement(FinancialHistory, { orderId: saved }));
  await expandHistory("History · all ledgers");
  const ledger = document.querySelector('[aria-label="All appointment refunds"]')!;
  const technical = ledger.querySelector<HTMLDetailsElement>('details')!;
  expect(technical.open).toBe(false);
  expect(technical.textContent).toContain(appt);
  const visibleCopy = ledger.cloneNode(true) as HTMLElement;
  visibleCopy.querySelectorAll('details').forEach(details => details.remove());
  expect(visibleCopy.textContent).toContain('Linked appointment');
  expect(visibleCopy.textContent).not.toContain(appt);
  expect(ledger.textContent).toContain('Recorded · ฿50 · transfer'); expect(ledger.textContent).toContain('Partial service return'); expect(ledger.textContent).toContain(appt); expect(ledger.textContent).toContain('Net balance after this return: ฿100 → ฿50'); expect(ledger.textContent).toContain('cashier@example.com');
  for (let i = 0; i < 3; i++) await click('Load older receipt activity');
  expect(document.querySelectorAll('[aria-label="All receipt activity"] li')).toHaveLength(61);
});
it('keeps empty filtered pages pageable instead of incorrectly announcing exhausted Orders', async () => {
  const backend = await createFixtureBackend(), orders = vi.fn();
  backend.override(api.pos.orders.listOrders, (args) => { orders(args.paginationOpts); return pageOf([], { isDone: false, continueCursor: 'next' }); });
  await show(backend, createElement(OrdersBrowser, { currentId: saved, onOpen: vi.fn() }));
  expect(document.body.textContent).not.toContain('No unpaid orders'); await click('Load more');
  expect(orders).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'next', numItems: 20 }));
});
it('keeps fees charged after an ordinary void and releases only a proven mistaken entry', async () => {
  const backend = await createFixtureBackend({ appointments: [{ appointmentId: appt, status: 'no_show' }] }), actions = backend.useActions();
  const { orderId } = await run(actions.addAppointmentFee({ appointmentId: appt, kind: 'no_show', amount: 50000, reason: 'No attendance' }));
  await probe(backend, orderId);
  await run(actions.takePayment({ orderId, expectedRevision: current.order.revision, expectedDue: 50000, idempotencyKey: 'fee-paid-before-void', tenders: [{ method: 'card', amount: 50000 }] }));
  await run(actions.voidOrder({ orderId, reason: 'Void receipt only; money remains' }));
  const denied = expect(actions.addAppointmentFee({ appointmentId: appt, kind: 'no_show', amount: 50000 })).rejects.toThrow('charged'); await tick(); await denied;
  await show(backend, createElement(AppointmentFeeControls, { appointment }));
  expect(document.body.textContent).toContain('already charged'); expect(button('Add fee to checkout')).toBeUndefined();
  const other = await createFixtureBackend({ appointments: [{ appointmentId: appt, status: 'no_show' }] }), otherActions = other.useActions();
  const fee = await run(otherActions.addAppointmentFee({ appointmentId: appt, kind: 'no_show', amount: 50000 }));
  await probe(other, fee.orderId);
  await run(otherActions.takePayment({ orderId: fee.orderId, expectedRevision: current.order.revision, expectedDue: 50000, idempotencyKey: 'mistaken-fee-payment', tenders: [{ method: 'card', amount: 50000 }] }));
  await run(otherActions.voidUnreceivedOrder({ orderId: fee.orderId, expectedCorrectionRevision: 0, idempotencyKey: 'fee-proved-unreceived', reason: 'No money received' }));
  await show(other, createElement(AppointmentFeeControls, { appointment }));
  expect(button('Add fee to checkout')).toBeTruthy();
  const replacement = await run(otherActions.addAppointmentFee({ appointmentId: appt, kind: 'no_show', amount: 50000 })); expect(replacement.orderId).not.toBe(fee.orderId);
});
it('restores externally edited appointment rows stale, updates from the real source snapshot, and retains original removal evidence', async () => {
  const backend = await createFixtureBackend(), actions = backend.useActions();
  const { orderId } = await run(actions.openOrderFor({ appointmentId: appt })); await probe(backend, orderId);
  await run(actions.discardOrder({ orderId, expectedRevision: current.order.revision, idempotencyKey: 'discard-before-edit' }));
  await act(async () => await backend.setAppointmentSnapshot(appt, { price: 140000, start: Date.now() - 3600000, revision: 1 }));
  await probe(backend, orderId); expect(review!.conflicts.some(c => c.kind === 'changed' && !c.blocking)).toBe(true);
  await run(actions.restoreOrder({ orderId, expectedRevision: current.order.revision, idempotencyKey: 'restore-after-edit' }));
  await probe(backend, orderId); expect(current.lines[0].unitPrice).toBe(160000); expect(current.lines[0].sourceIssue?.kind).toBe('changed');
  await run(actions.updateSourceLine({ lineId: current.lines[0]._id }));
  await probe(backend, orderId); expect(current.lines[0].unitPrice).toBe(140000); expect(current.lines[0].sourceIssue).toBeNull(); expect((await backend.appointmentSnapshot(appt))?.price).toBe(140000);
});
it('charges only unwaived stay terms and preserves the actual net deposit through discard and source updates', async () => {
  const bookingId = 'fxbkg000001' as Id<'bookings'>;
  const backend = await createFixtureBackend({ bookings: [{ id: bookingId, price: 25000, providerRefundWaived: 15000, deposit: 5000, paid: false }] }), actions = backend.useActions();
  const { orderId } = await run(actions.openOrderFor({ bookingId })); await probe(backend, orderId);
  expect(current.lines[0]).toMatchObject({ unitPrice: 10000, deposit: 5000 }); expect(current.totals.due).toBe(5000); expect(current.lines[0].detail).toContain('150 THB refunded charge waived');
  await run(actions.discardOrder({ orderId, expectedRevision: current.order.revision, idempotencyKey: 'waived-discard' }));
  await act(async () => await backend.setBookingSnapshot(bookingId, { price: 30000 }));
  await probe(backend, orderId);
  await run(actions.restoreOrder({ orderId, expectedRevision: current.order.revision, idempotencyKey: 'waived-restore' }));
  await probe(backend, orderId); expect(current.lines[0].sourceIssue?.kind).toBe('changed');
  await run(actions.updateSourceLine({ lineId: current.lines[0]._id }));
  await probe(backend, orderId); expect(current.lines[0]).toMatchObject({ unitPrice: 15000, deposit: 5000 }); expect(current.totals.due).toBe(10000);
});
it('recovers a lost fee response through its actual order link and never offers a duplicate collection', async () => {
  const backend = await createFixtureBackend({ appointments: [{ appointmentId: appt, status: 'no_show' }] });
  const actions = backend.useActions(), original = actions.addAppointmentFee;
  vi.spyOn(actions, 'addAppointmentFee').mockImplementationOnce(async args => { await original(args); throw new Error('Lost fee response'); });
  await show(backend, createElement(AppointmentFeeControls, { appointment }));
  await input('input', '500'); await input('textarea', 'No attendance'); await click('Add fee to checkout'); await tick();
  expect(document.body.textContent).toContain('response may have been lost'); expect(document.querySelector('a[href*="checkout?order="]')).toBeTruthy(); expect(button('Retry fee')).toBeUndefined();
  expect(await backend.appointmentSnapshot(appt)).toMatchObject({ status: 'no_show', price: 160000, paid: false });
});
it('shows an actual receipt-attributed appointment return with net balance and keeps issued money unchanged', async () => {
  const refunds: Doc<'appointmentRefunds'>[] = [];
  const backend = await createFixtureBackend({ appointmentRefunds: refunds }), actions = backend.useActions();
  const { orderId } = await run(actions.openOrderFor({ appointmentId: appt })); await probe(backend, orderId);
  await run(actions.takePayment({ orderId, expectedRevision: current.order.revision, expectedDue: 160000, idempotencyKey: 'appointment-receipt-paid', tenders: [{ method: 'card', amount: 160000 }] }));
  refunds.push({ _id: 'actual-appt-return' as Id<'appointmentRefunds'>, _creationTime: Date.now(), appointmentId: appt, orderId: orderId, amount: 20000, currency: 'THB', method: 'transfer', reason: 'Partial recorded return', effectiveAt: Date.now(), recordedAt: Date.now(), recordedBy: 'cashier@example.com', idempotencyKey: 'external-return', netBefore: 160000, netAfter: 140000 });
  await act(async () => await backend.setAppointmentSnapshot(appt, { amountRefunded: 20000 }));
  await probe(backend, orderId);
  expect(current.refunds[0]).toMatchObject({ sourceType: 'appointment', appointmentId: appt, amount: 20000 });
  expect(current.payments[0].amount).toBe(160000); expect(current.totals.total).toBe(160000);
  await show(backend, createElement(FinancialHistory, { orderId, view: current }));
  await expandHistory("History · all ledgers");
  expect(document.querySelector('[aria-label="All appointment refunds"]')!.textContent).toContain('Received on this receipt ฿1,600 · Net retained ฿1,400');
  const denied = expect(actions.voidUnreceivedOrder({ orderId, expectedCorrectionRevision: 0, idempotencyKey: 'refunded-reversal-denied', reason: 'Cannot reverse returned money' })).rejects.toThrow('refunded'); await tick(); await denied;
  await probe(backend, orderId); expect(current.order.state).toBe('paid'); expect(current.payments[0].amount).toBe(160000);
});
