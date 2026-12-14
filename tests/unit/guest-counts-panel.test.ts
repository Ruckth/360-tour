// @vitest-environment happy-dom
import { IntlProvider } from 'use-intl';
import { act, createElement, useState, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../messages/en.json';
import { GuestCountsPanel } from '@/components/booking/BookingPanels';

type Property = ComponentProps<typeof GuestCountsPanel>['property'];
const villa = { name: 'Pool Villa', maxGuests: 4 } as Property;
const intl = { locale: 'en', messages, children: null } satisfies ComponentProps<typeof IntlProvider>;

/** Holds both counts like the booking funnel does. */
function Harness({ adults: startAdults, childCount: startChildren }: { adults: number; childCount: number }) {
  const [adults, setAdults] = useState(startAdults);
  const [childCount, setChildren] = useState(startChildren);
  const panel = createElement(GuestCountsPanel, { property: villa, adults, childCount, onChangeAdults: setAdults, onChangeChildren: setChildren });
  return createElement(IntlProvider, intl, panel);
}

let root: Root;
const render = (adults: number, childCount: number) => act(async () => root.render(createElement(Harness, { adults, childCount })));
const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const limit = () => [...document.querySelectorAll('[role=status]')].map((node) => node.textContent).filter((text) => text?.includes('hosts up to'));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('soft-disables + when the other row fills the villa, says why, and frees it again', async () => {
  await render(1, 3);
  expect(document.body.textContent).toContain('Total guests: 4.');
  const addAdult = button('Add adult');
  expect(addAdult.disabled).toBe(false);
  expect(addAdult.getAttribute('aria-disabled')).toBe('true');
  expect(button('Add child').getAttribute('aria-disabled')).toBe('true');
  expect(limit()).toEqual([]);

  await act(async () => addAdult.click());
  expect(document.body.textContent).toContain('Total guests: 4.');
  expect(limit()).toEqual(['Pool Villa hosts up to 4 guests.']);

  await act(async () => button('Remove child').click());
  expect(document.body.textContent).toContain('Total guests: 3.');
  expect(button('Add adult').hasAttribute('aria-disabled')).toBe(false);
  await act(async () => button('Add adult').click());
  expect(document.body.textContent).toContain('Total guests: 4.');
});

it('disables − at the least: one adult, no children', async () => {
  await render(1, 0);
  expect(button('Remove adult').disabled).toBe(true);
  expect(button('Remove child').disabled).toBe(true);
  expect(button('Add child').disabled).toBe(false);
  expect(button('Add child').hasAttribute('aria-disabled')).toBe(false);
});
