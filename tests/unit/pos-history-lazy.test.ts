// @vitest-environment happy-dom
import { act } from '../support/checkout-act';
import { FixtureProvider, pageOf } from "../support/convex-client";
import { createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OrderId } from '@/components/checkout/backend';
import { createFixtureBackend, type CheckoutFixture } from '../support/checkout-backend';
import { OrderHistory, OrderHistoryList } from '@/components/checkout/OrderHistory';
import { HistoryDetails } from '@/components/checkout/HistoryDetails';
import { FinancialHistory } from '@/components/checkout/FinancialHistory';
import { api } from 'convex/_generated/api';
import type { Doc, Id } from 'convex/_generated/dataModel';

let root: Root;
const first = 'fxbill000002' as OrderId, second = 'fxbill000001' as OrderId;
const ledgers = {
  orderHistory: api.pos.orders.orderHistory,
  corrections: api.pos.orderHistoryPages.corrections,
  audit: api.pos.orderHistoryPages.audit,
  bookingRefunds: api.pos.orderHistoryPages.bookingRefunds,
  appointmentRefunds: api.pos.orderHistoryPages.appointmentRefunds,
  orderRefunds: api.pos.orderHistoryPages.orderRefunds,
};
const hooks = Object.keys(ledgers) as (keyof typeof ledgers)[];
const toggle = async (title: string, open: boolean) => act(async () => {
  const details = [...document.querySelectorAll('details')].find(d => d.querySelector('summary')?.textContent === title)!;
  details.open = open;
  details.dispatchEvent(new Event('toggle'));
});
const click = async (label: string) => act(async () => {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent === label)!;
  expect(button).toBeTruthy(); button.click();
});
const show = async (backend: CheckoutFixture, orderId = first) => act(async () => root.render(createElement(FixtureProvider, { backend },
  createElement(OrderHistory, { orderId }), createElement(FinancialHistory, { orderId }))));
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); root = createRoot(document.body.appendChild(document.createElement('div'))); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('subscribes only on first expansion, retains cursors while closed, and resets on every order switch', async () => {
  const corrections: Doc<'orderCorrections'>[] = [first, second].flatMap(orderId => Array.from({ length: 61 }, (_, i) => ({
    _id: `${orderId}-${i}` as Id<'orderCorrections'>, _creationTime: i, orderId, sequence: i + 1, kind: 'amended', reason: `${orderId} reason ${i}`, actor: 'cashier', recordedAt: i, idempotencyKey: `${orderId}-${i}`,
  })));
  const base = await createFixtureBackend({ financialHistory: { corrections } });
  for (const orderId of [first, second]) await base.useActions().addItem({ orderId, item: { kind: "extra", name: "History item", price: 10 } });
  const backend = base;
  // Every read of a ledger, by order: a closed disclosure reads nothing.
  const calls = Object.fromEntries(hooks.map(h => [h, vi.fn()]));
  for (const hook of hooks) backend.override(ledgers[hook] as typeof api.pos.orders.orderHistory, (args, next) => {
    calls[hook](args.orderId);
    return next(args);
  });
  await show(backend);
  for (const hook of hooks) expect(calls[hook]).not.toHaveBeenCalled();
  await toggle('History', true);
  expect(calls.orderHistory).toHaveBeenCalledWith(first);
  for (const hook of hooks.slice(1)) expect(calls[hook]).not.toHaveBeenCalled();
  await toggle('History · all ledgers', true);
  for (const hook of hooks) expect(calls[hook]).toHaveBeenCalledWith(first);
  await click('Load older payment corrections');
  const rows = () => document.querySelectorAll('[aria-label="Payment corrections"] li');
  expect(rows()).toHaveLength(40);
  await toggle('History · all ledgers', false); await toggle('History', false);
  await toggle('History · all ledgers', true); await toggle('History', true);
  expect(rows()).toHaveLength(40);
  await click('Load older payment corrections'); await click('Load older payment corrections');
  expect(rows()).toHaveLength(61);
  for (const hook of hooks) calls[hook].mockClear();
  await show(backend, second);
  expect(document.querySelectorAll('details[open]')).toHaveLength(0);
  for (const hook of hooks) expect(calls[hook]).not.toHaveBeenCalledWith(second);
  await toggle('History', true);
  expect(calls.orderHistory).toHaveBeenLastCalledWith(second);
  await toggle('History · all ledgers', true);
  expect(rows()).toHaveLength(20); expect(document.body.textContent).toContain(second);
  expect(document.body.textContent).not.toContain(`${first} reason`);
  await show(backend, first);
  expect(rows()).toHaveLength(0);
  await toggle('History · all ledgers', true);
  expect(rows()).toHaveLength(20);
});

it('keeps a receipt item-history failed continuation and its retry boundary through collapse/reopen, then clears it for a new order', async () => {
  const backend = await createFixtureBackend();
  let fail = false;
  const loadMore = vi.fn();
  backend.override(api.pos.orders.orderHistory, (args) => {
    if (args.paginationOpts.cursor === null) return pageOf([], { isDone: false, continueCursor: 'older' });
    loadMore(args.paginationOpts.numItems, args.paginationOpts.cursor);
    if (fail && args.orderId === first) throw new Error('Continuation failed');
    return pageOf([]);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // Receipt history keeps its disclosure even when a paged query fails.
  const showReceiptHistory = async (orderId = first) => act(async () => root.render(createElement(FixtureProvider, { backend },
    createElement(HistoryDetails, { orderId, title: 'History' } as ComponentProps<typeof HistoryDetails>, createElement(OrderHistoryList, { orderId })))));
  await showReceiptHistory(); await toggle('History', true);
  fail = true;
  await click('Load older order changes');
  expect(loadMore).toHaveBeenCalledWith(20, 'older');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load order history");
  fail = false;
  await toggle('History', false); await toggle('History', true);
  expect(document.querySelector('[role="alert"]')).toBeTruthy();
  await click('Try again');
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await click('Load older order changes');
  await showReceiptHistory(second);
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await toggle('History', true);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});


it('shows a compact collapsed History without subscribing even when no entries have been recorded', async () => {
  const backend = await createFixtureBackend();
  const useOrderHistory = vi.fn();
  backend.override(api.pos.orders.orderHistory, (args, next) => { useOrderHistory(args); return next(args); });
  await show(backend);
  expect([...document.querySelectorAll('summary')].some(el => el.textContent === 'History')).toBe(true);
  expect(useOrderHistory).not.toHaveBeenCalled();
  await toggle('History', true);
  expect(document.querySelector('[aria-label="Order history"]')?.textContent).toContain('No recorded item changes.');
});
