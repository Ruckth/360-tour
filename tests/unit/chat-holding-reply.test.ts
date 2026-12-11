// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HOLDING_REPLY_COUNT, holdingReply } from 'convex/shared/holdingReplyCopy';
import { ChatTypingBubble } from '@/components/chat/ChatTypingBubble';
import { HOLDING_REPLY_DELAY_MS, useHoldingReply } from '@/components/chat/session/useHoldingReply';

let root: Root;
const growth: { onfinish?: () => void; cancel: () => void } = { cancel: () => undefined };
const animate = vi.fn(() => growth);
const originalAnimate = HTMLElement.prototype.animate;
const motion = (reduce: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('reduce'), media: query }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  motion(false);
  animate.mockClear();
  HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  HTMLElement.prototype.animate = originalAnimate;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The session hook stays mounted while the chat panel (and its bubble) opens and closes. */
function Chat({ pendingMessageId, open, locale }: { pendingMessageId?: string; open: boolean; locale: string }) {
  const holdingText = useHoldingReply(pendingMessageId, locale);
  return pendingMessageId && open ? createElement(ChatTypingBubble, { label: 'Thinking...', holdingText }) : null;
}
const render = (props: Partial<Parameters<typeof Chat>[0]> = {}) => act(async () => {
  root.render(createElement(Chat, { pendingMessageId: 'guest-message', open: true, locale: 'en', ...props }));
});
const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const status = () => document.querySelector('[role="status"]');
const holdingText = () => document.querySelector('[data-testid="chat-holding-reply"]')?.textContent;
const variants = (locale: string) => Array.from({ length: HOLDING_REPLY_COUNT }, (_, index) => holdingReply(locale, index));

it('shows only the dots until the AI has been answering for 8 seconds', async () => {
  await render();
  await wait(HOLDING_REPLY_DELAY_MS - 1);
  expect(holdingText()).toBeUndefined();
  expect(status()?.getAttribute('aria-label')).toBe('Thinking...');
  expect(status()?.textContent).toBe('Thinking...');
});

it('then grows to a holding reply in the guest language, announced once', async () => {
  await render({ locale: 'th' });
  await wait(HOLDING_REPLY_DELAY_MS);
  expect(variants('th')).toContain(holdingText());
  // The live region's name stays the short label; its text is the one copy screen readers hear.
  expect(status()?.getAttribute('aria-label')).toBe('Thinking...');
  expect(status()?.querySelector('.sr-only')?.textContent).toBe(holdingText());
  expect(animate).toHaveBeenCalledTimes(1);
  const contents = status()?.querySelector<HTMLElement>('[data-chat-loading-contents]');
  expect(contents?.style.width).toMatch(/px$/);
  growth.onfinish?.();
  expect(contents?.style.width).toBe('');
});

it('shows nothing extra when the answer arrives first', async () => {
  await render();
  await wait(HOLDING_REPLY_DELAY_MS / 2);
  await render({ pendingMessageId: undefined });
  await wait(HOLDING_REPLY_DELAY_MS);
  await render();
  await wait(HOLDING_REPLY_DELAY_MS / 2);
  expect(holdingText()).toBeUndefined();
});

it('keeps the same wait and line when the chat is closed and reopened', async () => {
  await render();
  await wait(HOLDING_REPLY_DELAY_MS);
  const shown = holdingText();
  await render({ open: false });
  expect(status()).toBeNull();
  await render({ open: true });
  expect(holdingText()).toBe(shown);
});

it('never shows the same holding reply twice in a row', async () => {
  const seen: (string | null | undefined)[] = [];
  for (let round = 0; round < 6; round += 1) {
    await render();
    await wait(HOLDING_REPLY_DELAY_MS);
    seen.push(holdingText());
    await render({ pendingMessageId: undefined });
  }
  for (let index = 1; index < seen.length; index += 1) expect(seen[index]).not.toBe(seen[index - 1]);
});

it('skips the growing animation and bouncing dots when the guest prefers reduced motion', async () => {
  motion(true);
  await render();
  await wait(HOLDING_REPLY_DELAY_MS);
  expect(holdingText()).toBeTruthy();
  expect(animate).not.toHaveBeenCalled();
  for (const dot of status()?.querySelectorAll('[data-chat-loading-contents] .rounded-full') ?? []) expect(dot.className).toContain('motion-safe:animate-bounce');
});

it('starts a new wait when the next queued message becomes active', async () => {
  await render();
  await wait(HOLDING_REPLY_DELAY_MS);
  expect(holdingText()).toBeTruthy();
  await render({ pendingMessageId: 'next-message' });
  await wait(HOLDING_REPLY_DELAY_MS - 1);
  expect(holdingText()).toBeUndefined();
  await wait(1);
  expect(holdingText()).toBeTruthy();
});
