// @vitest-environment happy-dom
import { act } from '../support/checkout-act';
import { FixtureProvider, pageOf } from "../support/convex-client";
import { Component, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderId } from '@/components/checkout/types';
import { api } from 'convex/_generated/api';
import { OpenOrders } from "@/components/checkout/OrderStrip";
import { CheckoutView } from '@/components/checkout/CheckoutView';
import { createFixtureBackend, type CheckoutFixture } from '../support/checkout-backend';

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

let root: Root;
class PageBoundary extends Component<{ children?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? createElement('p', { 'data-testid': 'page-error' }, 'This view could not load') : this.props.children; }
}
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!;
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
async function render(backend: CheckoutFixture, orderId: OrderId) {
  await act(async () => root.render(createElement(PageBoundary, {}, createElement(FixtureProvider, { backend }, createElement(CheckoutView, { orderId, onOrderChange: () => {}, onPaid: () => {} })))));
}
async function setup() {
  const backend = await createFixtureBackend();
  const adding = backend.useActions().addItem({ item: { kind: 'extra', name: 'Audit item', price: 10000 } });
  await vi.advanceTimersByTimeAsync(200);
  return { backend, orderId: (await adding).orderId };
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks();
});

describe('Checkout error recovery', () => {
  it.each(['customer', 'booking'] as const)('keeps checkout usable when the %s search query fails', async kind => {
    const { backend, orderId } = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    if (kind === 'customer') backend.override(api.pos.customers.browseCustomers, () => { throw new Error('Search unavailable'); });
    else backend.override(api.pos.sourceReads.listAttachable, (args, next) => { if ((args.query ?? '').trim().length >= 2) throw new Error('Search unavailable'); return next(args); });
    await render(backend, orderId);
    await act(async () => button(kind === 'customer' ? 'Customer' : 'Add booking').click());
    await act(async () => type(document.querySelector<HTMLInputElement>(`input[aria-label="Search ${kind === 'customer' ? 'customers' : 'bookings'}"]`)!, 'Guest'));
    // A query error should be recoverable inside its dialog, like Orders, without losing the order UI.
    expect(document.querySelector('[data-testid="page-error"]')).toBeNull();
    expect(document.querySelector('[data-testid="order-title"]')?.textContent).toBe('Order #1043');
    expect(button('Try again')).toBeTruthy();
  });

  it('retains entered customer details for retry after create fails', async () => {
    const { backend, orderId } = await setup();
    vi.spyOn(backend.useActions(), 'createCustomer').mockRejectedValueOnce(new Error('Customer could not save'));
    await render(backend, orderId);
    await act(async () => button('Customer').click());
    await act(async () => button('New customer').click());
    await act(async () => type(document.querySelector<HTMLInputElement>('#customer-name')!, 'Recovery payer'));
    await act(async () => type(document.querySelector<HTMLInputElement>('#customer-phone')!, '0812345678'));
    await act(async () => document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Customer could not save');
    expect(document.querySelector<HTMLInputElement>('#customer-name')?.value).toBe('Recovery payer');
    expect(document.querySelector<HTMLInputElement>('#customer-phone')?.value).toBe('0812345678');
  });

  it('keeps an Orders query error inside the dialog and retries without losing checkout', async () => {
    const { backend, orderId } = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let failed = true;
    backend.override(api.pos.orders.listOrders, () => {
      if (failed) throw new Error('Orders unavailable');
      return pageOf([]);
    });
    await render(backend, orderId);
    await act(async () => button('Orders').click());
    expect(document.querySelector('[data-testid="page-error"]')).toBeNull();
    expect(document.querySelector('[data-testid="order-title"]')?.textContent).toBe('Order #1043');
    expect(document.body.textContent).toContain("Couldn't load orders");
    failed = false;
    await act(async () => button('Try again').click());
    expect(document.body.textContent).toContain('No unpaid orders.');
  });

  it('announces initial Orders loading and requests the next page once when tapped', async () => {
    const { backend, orderId } = await setup();
    const loadMore = vi.fn();
    let loaded = false;
    // The first page loads (with more behind it) only once `loaded`; the next page stays loading.
    backend.override(api.pos.orders.listOrders, (args, next) => {
      if (args.paginationOpts.cursor !== null) { loadMore(args.paginationOpts.numItems, args.paginationOpts.id); return undefined; }
      const page = loaded ? next(args) : undefined;
      return page && { ...page, isDone: false, continueCursor: 'next' };
    });
    await render(backend, orderId);
    await act(async () => button('Orders').click());
    expect(document.querySelector('[aria-label="Loading orders"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain('No unpaid orders.');
    loaded = true;
    await act(async () => backend.refresh());
    await act(async () => button('Load more').click());
    expect(loadMore).toHaveBeenCalledWith(20, expect.anything());
    // The override runs on every render; one tap must still open exactly one next-page request.
    expect(new Set(loadMore.mock.calls.map(([, id]) => id)).size).toBe(1);
  });

  it('shows a query loading state and keeps customer separate from booking', async () => {
    const { backend, orderId } = await setup();
    backend.override(api.pos.customers.browseCustomers, () => undefined);
    await render(backend, orderId);
    await act(async () => button('Customer').click());
    await act(async () => type(document.querySelector<HTMLInputElement>('[aria-label="Search customers"]')!, 'Anna'));
    expect(document.querySelector('[aria-label="Searching"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain('No booking');
    expect(document.body.textContent).not.toContain('No customer matches');
  });
});

it("keeps an order number through a failed lookup and retries only the result", async () => {
  const { backend, orderId } = await setup();
  vi.spyOn(console, "error").mockImplementation(() => {});
  let failed = true;
  const onOpen = vi.fn();
  backend.override(api.pos.orders.findOrderByNumber, () => {
    if (failed) throw new Error("Lookup unavailable");
    return orderId;
  });
  await act(async () => root.render(createElement(FixtureProvider, { backend }, createElement(OpenOrders, { currentId: orderId, onOpen }))));
  await act(async () => type(document.querySelector<HTMLInputElement>("#order-lookup")!, "1043"));
  await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(document.querySelector<HTMLInputElement>("#order-lookup")!.value).toBe("1043");
  expect(document.querySelector('[role="alert"]')!.textContent).toContain("Couldn’t find this order");
  expect(onOpen).not.toHaveBeenCalled();
  failed = false;
  await act(async () => button("Retry").click());
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(orderId);
});
