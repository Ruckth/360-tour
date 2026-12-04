// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from 'convex/server';
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Id } from 'convex/_generated/dataModel';
import { GuestCallbackButton } from '@/components/chat/GuestCallbackButton';
import { ChatMessages } from '@/components/chat/ChatMessages';
import { useChatTranscript } from '@/components/chat/session/useChatTranscript';
import { IntlProvider } from '@/platform/intl';
import messages from '../../messages/en.json';

const mock = vi.hoisted(() => ({ transcript: [] as unknown[], session: {}, request: vi.fn() }));
vi.mock('convex/react', async importOriginal => ({
  ...await importOriginal<typeof import('convex/react')>(),
  useMutation: () => mock.request,
  useQuery: (ref: FunctionReference<'query'>) => {
    switch (getFunctionName(ref)) {
      case 'messaging/chat:getMessages': return mock.transcript;
      case 'messaging/chat:getSession': return mock.session;
      default: return undefined;
    }
  },
}));
vi.mock('@/components/global/AnalyticsConsent', () => ({ AnalyticsConsentChoice: () => null }));

function GuestTranscript({ mode }: { mode: 'overlay' | 'page' }) {
  const transcript = useChatTranscript(null);
  return createElement(ChatMessages, {
    mode,
    resortName: 'Auralis Cove Retreat',
    messages: transcript.messages,
    messageActionCards: [],
    latestAssistantIndex: -1,
    canShowMessageSuggestions: false,
    visibleSuggestions: [],
    onSuggestionSelect: () => {},
    chatInputDisabled: false,
    isTyping: transcript.isTyping,
    initialPrompt: 'How can we help?',
    thinkingLabel: 'Thinking',
  });
}

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it.each(['overlay', 'page'] as const)('uses neutral speaker copy and announces one accepted handoff in %s mode', async mode => {
  mock.session = { aiPaused: true, handoffAccepted: false, staffReplyHours: 2 };
  mock.transcript = [
    { _id: 'old-guest', role: 'user', content: 'What time is check-out?' },
    { _id: 'staff', role: 'assistant', source: 'staff', content: 'Check-out is at noon.' },
    { _id: 'ai', role: 'assistant', source: 'ai', content: 'You can leave your bags at reception.' },
    { _id: 'latest-guest', role: 'user', content: 'Can I talk to someone about my booking?' },
  ];
  const render = () => act(async () => {
    const intl: ComponentProps<typeof IntlProvider> = {
      locale: 'en',
      timeZone: 'Asia/Bangkok',
      messages,
      children: createElement(GuestTranscript, { mode }),
    };
    root.render(createElement(IntlProvider, intl));
  });
  await render();
  const messageList = document.querySelector('[data-testid="chat-messages"]');
  if (!messageList) throw new Error("Expected guest transcript");
  expect(messageList.getAttribute('role')).toBe('log');
  expect(messageList.getAttribute('aria-label')).toBe('Auralis Cove Retreat');
  expect(messageList.textContent).toContain('Check-out is at noon.');
  expect(messageList.textContent).toContain('You can leave your bags at reception.');
  expect(messageList.textContent).not.toMatch(/AI concierge|Resort team|contact you|get back to you/i);
  expect(messageList.querySelectorAll('[role="status"]')).toHaveLength(0);

  mock.session = { aiPaused: true, handoffAccepted: true, staffReplyHours: 2 };
  await render();
  const notices = [...document.querySelectorAll('[data-testid="chat-messages"] [role="status"]')];
  expect(notices).toHaveLength(1);
  expect(notices[0].textContent).toMatch(/(?:right|relevant) person.*as soon as possible.*within 2 hours/i);
  expect(notices[0].textContent).toMatch(/sorry|apologi[sz]e/i);

  mock.session = { aiPaused: true, handoffAccepted: true, staffReplyHours: 0 };
  await render();
  const untimedNotice = document.querySelector('[data-testid="chat-messages"] [role="status"]')?.textContent;
  expect(untimedNotice).toMatch(/as soon as possible/i);
  expect(untimedNotice).not.toMatch(/within|\d/);
});

it('retains the request id on retry and gives no confirmation after a failed callback submission', async () => {
  const ensureSession = async () => ({sessionId: 'chat-session' as Id<'conversations'>,guestToken:'fixture'});
  mock.request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({messageId:'fixture'});
  const intl: ComponentProps<typeof IntlProvider> = { locale: 'en', messages, children: createElement(GuestCallbackButton, {ensureSession}) };
  await act(async () => root.render(createElement(IntlProvider, intl)));
  const button = document.querySelector('button')!;
  await act(async () => button.click());
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('couldn’t confirm');
  expect(document.body.textContent).not.toContain('within');
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(mock.request.mock.calls).toHaveLength(2);
  expect(mock.request.mock.calls[1][0]).toEqual(mock.request.mock.calls[0][0]);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it('preserves failure state and retry requestId when a new chat receives its first sessionId mid-callback, and resets on session restart', async () => {
  mock.request.mockReset();
  mock.request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ messageId: 'fixture' });
  let currentSessionId: string | undefined;
  const renderButton = () => act(async () => {
    const intl: ComponentProps<typeof IntlProvider> = {
      locale: 'en',
      messages,
      children: createElement(GuestCallbackButton, {
        sessionId: currentSessionId,
        ensureSession: async () => {
          currentSessionId = 'first-session';
          return { sessionId: currentSessionId as Id<'conversations'>, guestToken: 'fixture' };
        },
      }),
    };
    root.render(createElement(IntlProvider, intl));
  });

  await renderButton();
  const button = document.querySelector('button')!;
  await act(async () => button.click());
  // Parent re-renders with the newly created sessionId; the alert and requestId must survive.
  await renderButton();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('couldn’t confirm');

  await act(async () => document.querySelector('button')!.click());
  expect(mock.request.mock.calls).toHaveLength(2);
  expect(mock.request.mock.calls[1][0]).toEqual(mock.request.mock.calls[0][0]);

  // Restarting chat switches to a new sessionId, resetting the button back to enabled/idle.
  currentSessionId = 'restarted-session';
  await renderButton();
  expect((document.querySelector('button') as HTMLButtonElement).disabled).toBe(false);
});
