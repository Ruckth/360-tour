// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IntlProvider } from 'use-intl';
import { HOLDING_REPLY_COUNT, holdingReply } from 'convex/shared/holdingReplyCopy';
import { ChatTypingBubble, HOLDING_REPLY_DELAY_MS } from '@/components/chat/ChatTypingBubble';

let root: Root;
const animate = vi.fn();
const originalAnimate = HTMLElement.prototype.animate;
const motion = (reduce: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('reduce'), media: query }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  motion(false);
  animate.mockClear();
  HTMLElement.prototype.animate = animate;
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  HTMLElement.prototype.animate = originalAnimate;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const show = (locale = 'en') => act(async () => {
  const intl: ComponentProps<typeof IntlProvider> = { locale, timeZone: 'Asia/Bangkok', messages: {}, children: createElement(ChatTypingBubble, { label: 'Thinking...' }) };
  root.render(createElement(IntlProvider, intl));
});
const hide = () => act(async () => root.render(null));
const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const status = () => document.querySelector('[role="status"]');
const holdingText = () => document.querySelector('[data-testid="chat-holding-reply"]')?.textContent;

it('shows only the dots until the answer has taken 8 seconds', async () => {
  await show();
  await wait(HOLDING_REPLY_DELAY_MS - 1);
  expect(holdingText()).toBeUndefined();
  expect(status()?.getAttribute('aria-label')).toBe('Thinking...');
  expect(status()?.textContent).toBe('Thinking...');
});

it('then adds a holding reply in the guest language, announced to screen readers', async () => {
  await show('th');
  await wait(HOLDING_REPLY_DELAY_MS);
  const thai = Array.from({ length: HOLDING_REPLY_COUNT }, (_, index) => holdingReply('th', index));
  expect(thai).toContain(holdingText());
  expect(status()?.getAttribute('aria-label')).toBe(holdingText());
  expect(status()?.querySelector('.sr-only')?.textContent).toBe(holdingText());
  expect(animate).toHaveBeenCalledTimes(1);
});

it('shows nothing extra when the answer arrives first', async () => {
  await show();
  await wait(HOLDING_REPLY_DELAY_MS / 2);
  await hide();
  await wait(HOLDING_REPLY_DELAY_MS);
  expect(status()).toBeNull();
});

it('never shows the same holding reply twice in a row', async () => {
  const seen: (string | null | undefined)[] = [];
  for (let round = 0; round < 6; round += 1) {
    await show();
    await wait(HOLDING_REPLY_DELAY_MS);
    seen.push(holdingText());
    await hide();
  }
  for (let index = 1; index < seen.length; index += 1) expect(seen[index]).not.toBe(seen[index - 1]);
});

it('skips the growing animation when the guest prefers reduced motion', async () => {
  motion(true);
  await show();
  await wait(HOLDING_REPLY_DELAY_MS);
  expect(holdingText()).toBeTruthy();
  expect(animate).not.toHaveBeenCalled();
});
