// @vitest-environment happy-dom
import { IntlProvider } from 'use-intl';
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../messages/en.json';
import { ServiceCardBooking } from '@/components/services/ServiceCardBooking';

type Service = ComponentProps<typeof ServiceCardBooking>['service'];
const thai: Service = {
  slug: 'thai-massage', name: 'Thai massage', durationMin: 90, price: 120000, currency: 'THB',
  options: [{ durationMin: 60, price: 80000 }, { durationMin: 90, price: 120000 }, { durationMin: 120, price: 150000 }],
};
const facial: Service = { slug: 'facial', name: 'Facial', durationMin: 45, price: 150000, currency: 'THB' };

const intl = { locale: 'en', messages, children: null } satisfies ComponentProps<typeof IntlProvider>;

let root: Root;
const render = (service: Service) => act(async () => root.render(
  createElement(IntlProvider, intl, createElement(ServiceCardBooking, { service, locale: 'en', t: messages.ServiceCatalog }))));
const toggle = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Choose a duration');
const ask = () => document.querySelector<HTMLAnchorElement>('a')!;
const radio = (minutes: number) => document.querySelector<HTMLInputElement>(`input[type=radio][value="${minutes}"]`);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('keeps several lengths folded, asks with the default, and opens the chips in place', async () => {
  await render(thai);
  expect(document.body.textContent).toContain('60 / 90 / 120 min');
  expect(document.body.textContent).toContain('฿800–1,500');
  expect(radio(120)).toBeNull();
  expect(ask().getAttribute('href')).toContain('duration=90');

  const button = toggle()!;
  expect(button.getAttribute('aria-expanded')).toBe('false');
  await act(async () => button.click());
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const panel = document.getElementById(button.getAttribute('aria-controls')!)!;
  expect(panel.contains(radio(120))).toBe(true);
  expect(radio(90)!.checked).toBe(true);

  // The chips come right after their button, so Tab and screen readers reach them next.
  expect(button.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.body.textContent).toContain('Default: 90 min');
  // The price span gives way to an empty stand-in of the same size: said once (by the chips), no jump.
  expect(document.body.textContent).not.toContain('฿800–1,500');
  expect(document.querySelector('p > span.text-lg[aria-hidden="true"]')?.textContent).toBe('\u00a0');

  await act(async () => radio(120)!.click());
  expect(ask().getAttribute('href')).toContain('duration=120');

  await act(async () => button.click());
  expect(radio(120)).toBeNull();
  expect(ask().getAttribute('href')).toContain('duration=120');
  // Folded again, the card names the length Ask will send, not the default.
  expect(document.body.textContent).not.toContain('Default: 90 min');
  expect(document.body.textContent).toContain('Chosen: 120 min · ฿1,500');
});

it('shows one length and its price with no chips to open', async () => {
  await render(facial);
  expect(toggle()).toBeUndefined();
  expect(document.body.textContent).toContain('45 min');
  expect(document.body.textContent).toContain('฿1,500');
  expect(ask().getAttribute('href')).not.toContain('duration=');
});
