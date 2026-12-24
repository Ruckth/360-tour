// @vitest-environment happy-dom
import { act, createElement, useEffect, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { jsx } from 'react/jsx-runtime';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { getFunctionName, type FunctionReference } from 'convex/server';
import type { OptimisticLocalStore } from 'convex/browser';
import { ConvexError } from 'convex/values';
import { AIChatPage, AIChatWidget } from '@/components/chat/AIChatWidget';
import { ChatComposer } from '@/components/chat/ChatComposer';
import { ChatShell } from '@/components/chat/ChatShell';
import { useChatSession } from '@/components/chat/useChatSession';
import { getStoredGuestToken, getStoredSessionId } from '@/components/chat/session/credentials';
type MutationOptions = { optimisticUpdate?: (store: OptimisticLocalStore, args: never) => void };
const mocks = vi.hoisted(() => ({
  // Runs a write's optimistic update on the transcript, as Convex does until the write is answered.
  optimistic: vi.fn(),
  mutation: vi.fn(), touch: vi.fn(), search: new URLSearchParams(), router: { replace: vi.fn() },
  rows: [] as Array<{ _id: string; role: 'user' | 'assistant'; content: string }>, listeners: new Set<() => void>(),
  session: { aiPaused: false, pendingServiceConfirmation: false, pendingReplyMessageId: undefined as string | undefined },
  account: null as { status: "linked"; email: string; linkedAt: number } | null,
}));
vi.mock('use-intl', () => { const translate = (key: string) => key; return { useLocale: () => 'en', useTranslations: () => translate }; });
vi.mock('@/platform/navigation', () => ({ usePathname: () => '/chat', useSearchParams: () => mocks.search, useRouter: () => mocks.router }));
vi.mock('convex/react', async (importOriginal) => ({ ...await importOriginal<typeof import('convex/react')>(), ...(() => { const client = { mutation: (ref: FunctionReference<'mutation'>, args: unknown, options?: MutationOptions) => mocks.optimistic(ref, args, options) ?? getFunctionName(ref) === 'messaging/chat:touchSession' ? mocks.touch(args) : ['messaging/chat:createSession','messaging/chat:sendMessage','messaging/chat:claimBrowserHandoff','messaging/chat:identifyVisitor'].includes(getFunctionName(ref)) ? mocks.mutation(ref,args) : Promise.resolve(null), query: async () => [] }; return { useConvex: () => client }; })(), useConvexAuth: () => ({ isAuthenticated: !!mocks.account }), useQuery: (ref: FunctionReference<'query'>, args: unknown) => useSyncExternalStore(
  listener => { mocks.listeners.add(listener); return () => mocks.listeners.delete(listener); },
  () => args === 'skip' ? undefined : getFunctionName(ref) === 'messaging/chat:getMessages' ? mocks.rows : getFunctionName(ref) === 'pos/guestAccount:account' ? mocks.account : mocks.session,
), useMutation: () => mocks.mutation }));
vi.mock('@/components/chat/ChatContext', () => ({ useChatPageContext: () => null }));

let root: Root | null, chat: ReturnType<typeof useChatSession>;
function Harness({ initialDraft, mode }: { initialDraft?: string; mode: 'page' | 'overlay' }) {
  const value = useChatSession({ mode, initialOpen: mode === 'overlay', initialDraft, contactEmail: 'test@example.com', whatsappNumber: '123' });
  useEffect(() => { chat = value; }, [value]);
  const composer = createElement(ChatComposer, value);
  return mode === 'page' ? composer : jsx(ChatShell, {
    ...value, onOpen: value.openChat, onClose: value.closeChat, onRestart: value.restartChat, children: composer,
  });
}
async function mount(initialDraft?: string, mode: 'page' | 'overlay' = 'page') {
  const node = document.createElement('div'); document.body.append(node); root = createRoot(node);
  await act(async () => root!.render(createElement(Harness, { initialDraft, mode })));
}
async function unmount() { await act(async () => { root?.unmount(); root = null; }); }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
async function publish(rows: typeof mocks.rows, session: Partial<typeof mocks.session> = {}) {
  await act(async () => {
    mocks.rows = rows;
    mocks.session = { ...mocks.session, ...session };
    for (const listener of mocks.listeners) listener();
  });
}
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear(); sessionStorage.clear(); vi.clearAllMocks();
  window.history.replaceState(null, '');
  mocks.rows = []; mocks.session = { aiPaused: false, pendingServiceConfirmation: false, pendingReplyMessageId: undefined }; mocks.listeners.clear(); mocks.account = null; mocks.search.delete('handoff'); mocks.search.delete('service');
  mocks.touch.mockResolvedValue(undefined); mocks.optimistic.mockReset();
  mocks.mutation.mockImplementation(async (ref: FunctionReference<'mutation'>) => getFunctionName(ref) === 'messaging/chat:createSession' ? { sessionId: 'session-one', guestToken: 'token-one' } : { eventId: 'event', userMessageId: 'message', duplicate: false });
});
afterEach(async () => { await unmount(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });
it('renders connected transcripts only from subscription updates and never stores a transcript cache', async () => {
  await mount();
  await act(async () => chat.sendMessage('Hello'));
  expect(chat.messages).toEqual([]);
  await publish([{ _id: 'u1', role: 'user', content: 'Hello' }], { pendingReplyMessageId: 'u1' });
  expect(chat.isTyping).toBe(true);
  await publish([{ _id: 'u1', role: 'user', content: 'Hello' }, { _id: 'a1', role: 'assistant', content: 'Server reply' }], { pendingReplyMessageId: undefined });
  expect(chat.messages.map(message => message.content)).toEqual(['Hello', 'Server reply']); expect(chat.isTyping).toBe(false);
  expect(Object.keys(localStorage).some(key => key.startsWith('sv_chat_messages:'))).toBe(false);
  expect(getStoredGuestToken('session-one')).toBe('token-one');
});
it('shows the message at once with an empty box, and keeps its text for a retry until the server has it', async () => {
  mocks.optimistic.mockImplementation((_ref, args: never, options?: MutationOptions) => {
    options?.optimisticUpdate?.({
      getQuery: (_query: unknown, key: object) => { expect(key).toEqual({ sessionId: 'session-one', guestToken: 'token-one' }); return mocks.rows; },
      setQuery: (_query: unknown, _key: unknown, rows: typeof mocks.rows) => { mocks.rows = rows; for (const listener of mocks.listeners) listener(); },
    } as never, args);
  });
  await mount();
  const answer = deferred<unknown>(); mocks.mutation.mockReturnValueOnce(answer.promise);
  await act(async () => chat.setInput('Is the pool heated?'));
  let sending: Promise<void>; await act(async () => { sending = chat.sendMessage(chat.input); });
  expect(chat.messages).toMatchObject([{ role: 'user', content: 'Is the pool heated?', sending: true }]);
  expect(chat).toMatchObject({ input: '', isTyping: true });
  // A reload now would bring the text back under the same identifier, so it cannot arrive twice.
  const [sent] = sentMessages();
  expect(JSON.parse(sessionStorage.getItem('sv_chat_draft:v2')!)).toEqual({ text: 'Is the pool heated?', sessionId: 'session-one', clientMessageId: sent.clientMessageId });
  await publish([{ _id: 'u1', role: 'user', content: 'Is the pool heated?' }], { pendingReplyMessageId: 'u1' });
  await act(async () => answer.resolve({ eventId: 'event' })); await sending!;
  expect(chat.messages).toMatchObject([{ id: 'u1' }]); expect(chat.messages[0]).not.toHaveProperty('sending');
  expect(sessionStorage.getItem('sv_chat_draft:v2')).toBeNull();
});
it('keeps the composer available when staff resume AI after an unanswered message', async () => {
  await mount();
  const rows = [{ _id: 'staff-owned', role: 'user', content: 'Can you help?' }] satisfies typeof mocks.rows;
  await publish(rows, { aiPaused: true });
  await publish(rows, { aiPaused: false });
  await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
  expect(chat.isTyping).toBe(false);
  expect(chat.holdingText).toBeUndefined();
  expect(document.querySelector('textarea')?.disabled).toBe(false);
});

it.each([false, true])('retries an ambiguous admission with the same identifier (reload: %s)', async (reload) => {
  await mount();
  mocks.mutation.mockRejectedValueOnce(new Error('connection dropped'));
  await act(async () => chat.sendMessage('Keep this draft'));
  expect(chat.input).toBe('Keep this draft'); expect(chat.messages).toEqual([]);
  expect(document.querySelector('[role=alert]')?.textContent).toContain('sendFailed');
  expect(document.querySelector('textarea')?.getAttribute('aria-describedby')).toBe(document.querySelector('[role=alert]')?.id);
  const first = mocks.mutation.mock.calls.find(([ref]) => getFunctionName(ref) === 'messaging/chat:sendMessage')![1];
  if (reload) {
    await unmount();
    await mount();
  }
  expect(chat.input).toBe('Keep this draft');
  await act(async () => chat.sendMessage(chat.input));
  const calls = mocks.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'messaging/chat:sendMessage');
  expect(calls.at(-1)![1].clientMessageId).toBe(first.clientMessageId);
  expect(chat.input).toBe('');
  expect(document.querySelector('[role=alert]')).toBeNull();
});
it.each([undefined, 'Massage enquiry'])('can send an edited draft after a lost acknowledgement and a reload (prefill: %s)', async (prefill) => {
  const admitted = new Map<string, string>();
  mocks.mutation.mockImplementation(async (ref: FunctionReference<'mutation'>, args: { clientMessageId: string; content: string }) => {
    if (getFunctionName(ref) !== 'messaging/chat:sendMessage') return { sessionId: 'session-one', guestToken: 'token-one' };
    const previous = admitted.get(args.clientMessageId);
    if (previous && previous !== args.content) throw new Error('This message identifier was used for different content');
    admitted.set(args.clientMessageId, args.content);
    if (args.content === 'Two nights') throw new Error('Acknowledgement lost');
    return { eventId: 'event', userMessageId: 'message', duplicate: false };
  });
  await mount(prefill);
  await act(async () => chat.sendMessage('Two nights'));
  await act(async () => chat.setInput('Three nights'));
  await unmount();
  await mount(prefill);
  expect(chat.input).toBe('Three nights');
  await act(async () => chat.sendMessage(chat.input));
  expect([...admitted.values()]).toEqual(['Two nights', 'Three nights']);
  expect(chat.sendError).toBeNull();
});
it.each([undefined, 'Massage enquiry'])('keeps a restored draft empty after the guest clears it and reloads (prefill: %s)', async (prefill) => {
  await mount(prefill);
  await act(async () => chat.setInput('Old question'));
  await unmount();
  await mount(prefill);
  expect(chat.input).toBe('Old question');
  await act(async () => chat.setInput(''));
  await unmount();
  await mount(prefill);
  expect(chat.input).toBe('');
  if (prefill) {
    await unmount();
    window.history.pushState(null, '', '/chat?service=massage');
    await mount(prefill);
    expect(chat.input).toBe(prefill);
  }
});
it('recovers a legacy edited draft after the server rejects its conflicting message identifier', async () => {
  const legacy = { text: 'Three nights', sessionId: 'session-one', clientMessageId: 'legacy-message-id' };
  sessionStorage.setItem('sv_chat_draft:v2', JSON.stringify(legacy));
  await mount();
  mocks.mutation.mockRejectedValueOnce(new ConvexError({ code: 'MESSAGE_ID_CONFLICT', message: 'This message identifier was used for different content' }));
  await act(async () => chat.sendMessage(chat.input));
  expect(chat.sendError).toBe('sendFailed');
  await unmount();
  await mount();
  expect(chat.input).toBe(legacy.text);
  await act(async () => chat.sendMessage(chat.input));
  const sent = mocks.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'messaging/chat:sendMessage');
  expect(sent[0][1].clientMessageId).toBe(legacy.clientMessageId);
  expect(sent[1][1].clientMessageId).not.toBe(legacy.clientMessageId);
  expect(chat.sendError).toBeNull();
});
it('does not persist a session created after unmount', async () => {
  const late = deferred<{ sessionId: string; guestToken: string }>(); mocks.mutation.mockReturnValueOnce(late.promise);
  await mount(); await unmount(); await act(async () => late.resolve({ sessionId: 'late-session', guestToken: 'late-token' }));
  expect(getStoredSessionId()).toBeNull(); expect(getStoredGuestToken('late-session')).toBeUndefined();
});
it('keeps a service question as an editable draft without sending it on session creation', async () => {
  await mount('Can I book a massage?'); expect(chat.input).toBe('Can I book a massage?');
  expect(mocks.mutation.mock.calls.some(([ref]) => getFunctionName(ref) === 'messaging/chat:sendMessage')).toBe(false);
});
it('sends explicit service attendance once and keeps verified contact out of draft storage', async () => {
  mocks.search.set('service', 'thai-massage');
  mocks.account = { status: 'linked', email: 'guest@example.com', linkedAt: 123 };
  await mount();
  const checkbox = document.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  expect(checkbox.checked).toBe(false);
  await act(async () => checkbox.click());
  expect(checkbox.checked).toBe(true);
  mocks.mutation.mockRejectedValueOnce(new Error('connection dropped'));
  await act(async () => chat.sendMessage('Yes, book it'));
  expect(sessionStorage.getItem('sv_chat_draft:v2')).not.toContain('guest@example.com');
  await act(async () => chat.sendMessage('Yes, book it'));
  expect(checkbox.checked).toBe(false);
  await act(async () => chat.sendMessage('Thank you'));
  const sent = mocks.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'messaging/chat:sendMessage').map(([, args]) => args);
  const serviceForMe = { email: 'guest@example.com', linkedAt: 123 };
  expect(sent).toMatchObject([{ serviceForMe }, { serviceForMe }, {}]);
  expect(sent[0].clientMessageId).toBe(sent[1].clientMessageId);
  expect(sent[2]).not.toHaveProperty('serviceForMe');
});
it.each(['page', 'overlay'] as const)('offers service attendance opt-in in %s chat without ?service= while a service quote awaits confirmation', async (mode) => {
  mocks.account = { status: 'linked', email: 'guest@example.com', linkedAt: 456 };
  await mount(undefined, mode);
  if (mode === 'overlay') await act(async () => { await vi.advanceTimersByTimeAsync(260); });
  expect(document.querySelector('input[type=checkbox]')).toBeNull();
  await act(async () => {
    mocks.session = { ...mocks.session, pendingServiceConfirmation: true };
    for (const listener of mocks.listeners) listener();
  });
  const checkbox = document.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  expect(checkbox).not.toBeNull();
  expect(checkbox.checked).toBe(false);
  await act(async () => checkbox.click());
  await act(async () => chat.sendMessage('Yes, confirm'));
  const sent = mocks.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'messaging/chat:sendMessage').map(([, args]) => args);
  expect(sent.at(-1)).toMatchObject({ serviceForMe: { email: 'guest@example.com', linkedAt: 456 } });
});
it('does not consume a late handoff or navigate after unmount', async () => {
  mocks.search.set('handoff', 'one-time'); const late = deferred<null>(); mocks.mutation.mockReturnValueOnce(late.promise);
  await mount(); await unmount(); await act(async () => late.resolve(null)); expect(mocks.router.replace).not.toHaveBeenCalled();
});
it('removes the old token on restart and drops the earlier pending admission result', async () => {
  await mount(); const pending = deferred<unknown>(); mocks.mutation.mockReturnValueOnce(pending.promise);
  let send: Promise<void>; await act(async () => { send = chat.sendMessage('Old question'); });
  mocks.mutation.mockResolvedValueOnce({ sessionId: 'session-two', guestToken: 'token-two' });
  await act(async () => chat.restartChat());
  await act(async () => pending.resolve({ eventId: 'old-event' })); await send!;
  expect(getStoredGuestToken('session-one')).toBeUndefined(); expect(getStoredSessionId()).toBe('session-two'); expect(chat.messages).toEqual([]);
});
it('clears viewport timers and subscriptions on unmount', async () => {
  await mount(); expect(mocks.listeners.size).toBeGreaterThan(0); await unmount(); expect(mocks.listeners.size).toBe(0); expect(vi.getTimerCount()).toBe(0);
});
it('shares one slow session creation between restart and the open-session effect', async () => {
  await mount();
  const late = deferred<{ sessionId: string; guestToken: string }>(); mocks.mutation.mockReturnValueOnce(late.promise);
  let restarting: Promise<void>;
  await act(async () => { restarting = chat.restartChat(); });
  expect(mocks.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'messaging/chat:createSession')).toHaveLength(2); // initial + restart
  await act(async () => late.resolve({ sessionId: 'session-two', guestToken: 'token-two' })); await restarting!;
  expect(getStoredSessionId()).toBe('session-two'); expect(getStoredGuestToken('session-one')).toBeUndefined();
});

it('announces rate-limit refusal, preserves the draft and offers direct contact until retry succeeds', async () => {
  await mount();
  mocks.mutation.mockRejectedValueOnce(new ConvexError({ kind: 'RateLimited', name: 'global', retryAfter: 60000 }));
  await act(async () => chat.sendMessage('Please help'));
  expect(chat.messages).toEqual([]);
  expect(chat.input).toBe('Please help');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('sendRateLimited');
  expect(document.querySelector('[role=alert] a')?.getAttribute('href')).toBe('mailto:test@example.com?body=Please%20help');
  const first = mocks.mutation.mock.calls.find(([ref]) => getFunctionName(ref) === 'messaging/chat:sendMessage')![1];
  await act(async () => chat.sendMessage('Please help'));
  const last = mocks.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'messaging/chat:sendMessage').at(-1)![1];
  expect(last.clientMessageId).toBe(first.clientMessageId);
  expect(chat.input).toBe('');
  expect(document.querySelector('[role=alert]')).toBeNull();
});

const sentMessages = () => mocks.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'messaging/chat:sendMessage').map(([, args]) => args);
it('sends at once from an open session, without another session check first', async () => {
  await mount();
  mocks.touch.mockClear();
  mocks.touch.mockReturnValue(new Promise(() => undefined)); // A check that never comes back must not hold the message.
  await act(async () => chat.sendMessage('Hello'));
  expect(sentMessages()).toMatchObject([{ content: 'Hello', sessionId: 'session-one', guestToken: 'token-one' }]);
  expect(mocks.touch).not.toHaveBeenCalled();
  expect(chat.input).toBe('');
});
it('opens a new session and sends there when the saved one has ended', async () => {
  await mount();
  const ended = new ConvexError({ code: 'INVALID_GUEST_TOKEN', message: 'ended' });
  mocks.touch.mockRejectedValue(ended);
  mocks.mutation.mockImplementation(async (ref: FunctionReference<'mutation'>, args: { sessionId?: string }) => {
    if (getFunctionName(ref) === 'messaging/chat:createSession') return { sessionId: 'session-two', guestToken: 'token-two' };
    if (args.sessionId === 'session-one') throw ended;
    return { eventId: 'event', userMessageId: 'message', duplicate: false };
  });
  await act(async () => chat.sendMessage('Hello again'));
  expect(sentMessages().map(args => args.sessionId)).toEqual(['session-one', 'session-two']);
  expect(getStoredSessionId()).toBe('session-two');
  expect(chat.sendError).toBeNull();
  expect(chat.input).toBe('');
});
it('names the question only when the guest taps it, never for the same words typed', async () => {
  await mount();
  await act(async () => chat.sendMessage({ id: 'guests', text: 'suggestionGuests', source: 'static' }));
  await act(async () => chat.sendMessage('suggestionGuests'));
  await act(async () => chat.sendMessage('How many people fit?'));
  expect(sentMessages().map(args => args.suggestion)).toEqual(['guests', undefined, undefined]);
});

it('clears a send error when starting a fresh conversation', async () => {
  await mount();
  mocks.mutation.mockRejectedValueOnce(new Error('offline'));
  await act(async () => chat.sendMessage('Unsent'));
  expect(chat.sendError).toBe('sendFailed');
  mocks.mutation.mockResolvedValueOnce({ sessionId: 'session-two', guestToken: 'token-two' });
  await act(async () => chat.restartChat());
  expect(chat.sendError).toBeNull();
});

it('focuses the overlay while the composer waits and keeps the control the user chooses', async () => {
  const session = deferred<{ sessionId: string; guestToken: string }>();
  mocks.mutation.mockImplementationOnce(() => session.promise);
  await mount(undefined, 'overlay');
  await act(async () => { await vi.advanceTimersByTimeAsync(260); });

  const panel = document.querySelector('[data-testid="chat-panel"]')!;
  const input = panel.querySelector('textarea')!;
  const close = panel.querySelector<HTMLButtonElement>('button[aria-label="close"]')!;
  expect(input.disabled).toBe(true);
  expect(document.activeElement).toBe(close);

  const restart = panel.querySelector<HTMLButtonElement>('button[aria-label^="restartChat"]')!;
  await act(async () => restart.focus());
  await act(async () => session.resolve({ sessionId: 'session-one', guestToken: 'token-one' }));
  expect(input.disabled).toBe(false);
  expect(document.activeElement).toBe(restart);

  await act(async () => chat.closeChat());
  await act(async () => { await vi.advanceTimersByTimeAsync(220); });
  await act(async () => chat.openChat());
  expect(document.activeElement).toBe(document.querySelector('[data-testid="chat-panel"] textarea'));
});

it.each(['page', 'overlay'] as const)('dismisses the LINE dialog before closing desktop chat in %s mode', async (mode) => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(min-width: 768px)', media: query,
    addEventListener: () => undefined, removeEventListener: () => undefined,
  }));
  const props = { contactEmail: 'test@example.com', whatsappNumber: '123', lineQrImage: '/line-qr.png' };
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root!.render(mode === 'page'
    ? createElement(AIChatPage, props)
    : createElement(AIChatWidget, { ...props, initialOpen: true })));
  const pressEscape = async () => {
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  };
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Open LINE chat"]')!;
  await act(async () => trigger.click());
  expect(document.querySelector('[role=dialog]')).not.toBeNull();
  await pressEscape();
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(document.querySelector('[data-testid=chat-panel]')).not.toBeNull();
  expect(mocks.router.replace).not.toHaveBeenCalled();
  await pressEscape();
  expect(document.querySelector('[data-testid=chat-panel]')).toBeNull();
  if (mode === 'page') expect(mocks.router.replace).toHaveBeenCalledWith('/');
});

it.each(['page', 'overlay'] as const)('identifies the property chat in %s mode and preserves the launcher name', async mode => {
  const propertyName = 'Tideglass Pool Residence';
  const props = { propertyName, propertySlug: 'pool-villa', contactEmail: 'test@example.com', whatsappNumber: '123' };
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root!.render(mode === 'page' ? createElement(AIChatPage, props) : createElement(AIChatWidget, props)));
  if (mode === 'overlay') {
    const launcher = document.querySelector<HTMLButtonElement>('button[aria-label="open"]')!;
    expect(document.getElementById(launcher.getAttribute('aria-describedby')!)?.textContent).toBe('Auralis Cove Retreat');
    await act(async () => launcher.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(260); });
  }
  const panel = document.querySelector('[data-testid="chat-panel"]')!;
  expect(panel.textContent).toContain(propertyName);
  expect(panel.querySelector('[role="log"]')?.getAttribute('aria-label')).toBe(propertyName);
});

it('keeps guest messaging actions in flow between the transcript and composer so they never overlap chat cards', async () => {
  const node = document.createElement('div');
  document.body.append(node);
  root = createRoot(node);
  await act(async () =>
    root!.render(
      createElement(AIChatPage, {
        contactEmail: 'test@example.com',
        whatsappNumber: '+66812345678',
      }),
    ),
  );

  const panel = document.querySelector('[data-testid="chat-panel"]')!;
  const actions = panel.querySelector<HTMLElement>('[data-testid="floating-contact-actions"]')!;
  const footer = panel.querySelector<HTMLElement>('[data-testid="chat-footer"]')!;
  const messages = panel.querySelector<HTMLElement>('[data-testid="chat-messages"]')!;

  expect(actions).not.toBeNull();
  expect(footer.contains(actions)).toBe(false);
  expect(actions.className).toContain('shrink-0');
  expect(actions.className).not.toContain('absolute');
  expect(actions.style.bottom).toBe('');
  expect(messages.style.paddingBottom).toBe('');
  expect(actions.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(messages.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

describe('G22 restart confirmation', () => {
  const createCalls = () => mocks.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'messaging/chat:createSession').length;
  const panelButton = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="chat-panel"] button')].find(button => button.textContent === name)!;
  const restartButton = () => document.querySelector<HTMLButtonElement>('button[aria-label^="restartChat"]')!;
  async function openOverlayWithTranscript() {
    await mount(undefined, 'overlay');
    await act(async () => { await vi.advanceTimersByTimeAsync(260); });
    await publish([{ _id: 'u1', role: 'user', content: 'Keep me' }, { _id: 'a1', role: 'assistant', content: 'Reply' }]);
  }

  it('restarts an empty chat at once, without asking', async () => {
    await mount(undefined, 'overlay');
    await act(async () => { await vi.advanceTimersByTimeAsync(260); });
    const before = createCalls();
    await act(async () => restartButton().click());
    expect(document.querySelector('[data-testid="chat-restart-confirm"]')).toBeNull();
    expect(createCalls()).toBe(before + 1);
  });

  it('Keep chatting retains the transcript and draft and returns focus to Restart', async () => {
    await openOverlayWithTranscript();
    await act(async () => chat.setInput('half-typed'));
    const before = createCalls();
    await act(async () => restartButton().click());
    const dialog = document.querySelector('[data-testid="chat-restart-confirm"]')!;
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(restartButton().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(panelButton('restartKeep'));
    await act(async () => panelButton('restartKeep').click());
    expect(document.querySelector('[data-testid="chat-restart-confirm"]')).toBeNull();
    expect(document.activeElement).toBe(restartButton());
    expect(chat.messages.map(message => message.content)).toEqual(['Keep me', 'Reply']);
    expect(chat.input).toBe('half-typed');
    expect(createCalls()).toBe(before);
  });

  it('Escape cancels the question without closing the overlay', async () => {
    await openOverlayWithTranscript();
    await act(async () => restartButton().click());
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(document.querySelector('[data-testid="chat-restart-confirm"]')).toBeNull();
    expect(chat.open).toBe(true);
    expect(document.activeElement).toBe(restartButton());
  });

  it('confirming restarts exactly once, even while a reply is pending', async () => {
    await openOverlayWithTranscript();
    const pendingSend = deferred<unknown>(); mocks.mutation.mockReturnValueOnce(pendingSend.promise);
    let send: Promise<void>; await act(async () => { send = chat.sendMessage('Still waiting'); });
    expect(chat.hasConversation).toBe(true);
    const before = createCalls();
    mocks.mutation.mockResolvedValueOnce({ sessionId: 'session-two', guestToken: 'token-two' });
    await act(async () => restartButton().click());
    await act(async () => panelButton('restartConfirm').click());
    expect(createCalls()).toBe(before + 1);
    await act(async () => pendingSend.resolve({ eventId: 'late' })); await send!;
    await publish([]);
    expect(chat.messages).toEqual([]);
    expect(chat.input).toBe('');
    expect(getStoredSessionId()).toBe('session-two');
    expect(document.activeElement).toBe(restartButton());
  });
});

describe('G24 per-app contact drafts', () => {
  const handleInput = () => document.querySelector<HTMLInputElement>('input[aria-label="contactHandle"]')!;
  async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  // Radix Select's onValueChange only patches preferredApp; reproduce that update directly.
  const choose = (app: 'whatsapp' | 'line') => act(async () => chat.setContactForm(current => ({ ...current, preferredApp: app })));
  const identifyCalls = () => mocks.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'messaging/chat:identifyVisitor').map(([, args]) => args);

  it('captures explicit email permission and clears it when the guest changes the address', async () => {
    await mount();
    const email = document.querySelector<HTMLInputElement>('input[type="email"]')!;
    await type(email, 'hana.sato@example.test');
    const permission = email.form!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(permission.checked).toBe(false);
    await act(async () => permission.click());
    await act(async () => email.form!.requestSubmit());
    expect(identifyCalls().at(-1)).toMatchObject({ email: 'hana.sato@example.test', allowEmailFollowUp: true });
    await type(email, 'hana.new@example.test');
    expect(permission.checked).toBe(false);
    await act(async () => email.form!.requestSubmit());
    expect(identifyCalls().at(-1)).toMatchObject({ email: 'hana.new@example.test', allowEmailFollowUp: false });
  });

  it('WhatsApp → LINE → WhatsApp restores each app draft and submits only the selected handle', async () => {
    await mount();
    await type(handleInput(), '+66 81 234 5678');
    await choose('line');
    expect(handleInput().value).toBe('');
    await type(handleInput(), 'auralis-guest');
    await choose('whatsapp');
    expect(handleInput().value).toBe('+66 81 234 5678');
    await act(async () => { handleInput().form!.requestSubmit(); });
    expect(identifyCalls().at(-1)).toMatchObject({ contactApp: 'whatsapp', phone: '+66 81 234 5678', contactHandle: '+66 81 234 5678' });
    await choose('line');
    expect(handleInput().value).toBe('auralis-guest');
    await act(async () => { handleInput().form!.requestSubmit(); });
    expect(identifyCalls().at(-1)).toMatchObject({ contactApp: 'line', phone: undefined, contactHandle: 'auralis-guest' });
  });

  it('a failed save keeps the submitted draft, and editing clears the stale status', async () => {
    await mount();
    await type(handleInput(), 'line-id-1');
    await choose('line');
    await type(handleInput(), 'line-id-2');
    mocks.mutation.mockImplementation(async (ref: FunctionReference<'mutation'>) => {
      if (getFunctionName(ref) === 'messaging/chat:identifyVisitor') throw new Error('offline');
      return getFunctionName(ref) === 'messaging/chat:createSession' ? { sessionId: 'session-one', guestToken: 'token-one' } : { eventId: 'event' };
    });
    await act(async () => { handleInput().form!.requestSubmit(); });
    expect(chat.contactStatus).toBe('error');
    expect(handleInput().value).toBe('line-id-2');
    await choose('whatsapp');
    expect(handleInput().value).toBe('line-id-1');
    await type(handleInput(), 'line-id-1 edited');
    expect(chat.contactStatus).toBe('idle');
  });
});
