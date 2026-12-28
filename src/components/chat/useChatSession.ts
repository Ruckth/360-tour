import { resort } from "@/lib/data/resort-config";
import { ConvexError } from 'convex/values';
import type { Id } from 'convex/_generated/dataModel';
import { getStoredGuestToken } from '@/components/chat/session/credentials';
import { useLocale, useTranslations } from 'use-intl';
import { usePathname, useRouter, useSearchParams } from '@/platform/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type SetStateAction } from 'react';
import { useConvex } from 'convex/react';
import { captureForBooking } from '@/lib/marketing/capture';
import { api } from 'convex/_generated/api';
import { useChatPageContext } from './ChatContext';
import { emptyContactForm, selectedContactHandle, type ContactForm } from './ChatComposer';
import type { ChatSuggestion } from './chat-types';

import { getChatActionCard, resolveChatActionHint } from '@/lib/chat/action-card';
import { localizeHref } from '@/i18n/routing';
import { type ChatVillaRef } from '@/lib/chat/booking-intent';
import { buildChatHref, CHAT_RETURN_TO_PARAM, getPathWithSearch, getSafeChatReturnTo, usesFloatingChatOnMobile } from '@/lib/chat/navigation';
import { CHAT_HANDOFF_PARAM, stripChatHandoffParam } from '@/lib/chat/external-browser';
import { invalidGuest, useGuestSession, type GuestCredentials } from './session/useGuestSession';
import { latestExchangeFromMessages, previousUserMessageFor, showSending, useChatTranscript } from './session/useChatTranscript';
import { useChatViewport } from './session/useChatViewport';
import { useChatHandoff } from './session/useChatHandoff';
import { useChatSuggestions } from './session/useChatSuggestions';
import { useHoldingReply } from './session/useHoldingReply';
import { followTranscript } from '@/lib/chat/transcript-scroll';

export type ChatExperienceProps = {
  mode: 'page' | 'overlay'; propertySlug?: string; propertyName?: string; contactEmail: string; whatsappNumber: string;
  lineId?: string; lineUrl?: string; lineQrImage?: string; initialOpen?: boolean; initialDraft?: string;
};
/** Only an unsent/retriable command is stored. Acknowledged transcripts always come from Convex. */
export type ServiceAttendanceAccount = { email: string; linkedAt: number };

type Draft = { text: string; clientMessageId?: string; sessionId?: string; serviceForMe?: ServiceAttendanceAccount };
const DRAFT_KEY = 'sv_chat_draft:v2';
function readDraft(): Draft | null {
  try { const draft: unknown = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null');
    if (draft && typeof draft === 'object' && 'text' in draft && typeof draft.text === 'string') return draft as Draft;
  } catch { /* Storage can be disabled. */ }
  return null;
}
function persistDraft(draft: Draft | null) {
  try {
    if (draft) sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ text: draft.text, clientMessageId: draft.clientMessageId, sessionId: draft.sessionId }));
    else sessionStorage.removeItem(DRAFT_KEY);
  } catch { /* Chat still works without storage. */ }
}
export function useChatSession(props: ChatExperienceProps) {
  const { mode, propertySlug, propertyName, initialOpen = false, initialDraft = '' } = props;
  const t = useTranslations('Chat'), locale = useLocale(), router = useRouter(), pathname = usePathname(), searchParams = useSearchParams();
  const convex = useConvex();
  const pageContext = useChatPageContext();
  const activePropertySlug = propertySlug ?? pageContext?.context.propertySlug;
  const activePropertyName = propertyName ?? pageContext?.context.propertyName;
  const [open, setOpen] = useState(mode === 'page');
  const [mounted, setMounted] = useState(false), [hydrated, setHydrated] = useState(false);
  const [input, setInput] = useState(initialDraft), [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [serviceForMe, setServiceForMe] = useState<ServiceAttendanceAccount>();
  const [villas, setVillas] = useState<ChatVillaRef[]>();
  const [contactForm, setContactFormState] = useState<ContactForm>(emptyContactForm);
  const [contactStatus, setContactStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  // Editing after a save or failure clears the stale status; an in-flight save keeps its own.
  const setContactForm = useCallback((update: SetStateAction<ContactForm>) => {
    setContactFormState(update); setContactStatus(status => status === 'saving' ? status : 'idle');
  }, []);
  const pending = useRef<Draft | null>(null);
  const activeSubmission = useRef<AbortController | null>(null);
  const currentPath = getPathWithSearch(pathname, searchParams.toString());
  const claimedHandoff = useCallback(() => router.replace(stripChatHandoffParam(currentPath)), [router, currentPath]);
  const guest = useGuestSession(activePropertySlug, open && hydrated, searchParams.get(CHAT_HANDOFF_PARAM), claimedHandoff);
  const transcript = useChatTranscript(guest.credentials);
  const showServiceAttendance = transcript.pendingServiceConfirmation || (mode === 'page' && Boolean(searchParams.get('service')));
  const messages = transcript.messages;
  const whatsappUpdates = transcript.pendingServiceConfirmation && guest.credentials ? {
    checked: transcript.whatsappUpdates,
    onChange: (on: boolean) => {
      const { sessionId, guestToken } = guest.credentials!;
      void convex.mutation(api.messaging.chat.setServiceWhatsapp, { sessionId, guestToken: getStoredGuestToken(sessionId) ?? guestToken, on }, {
        optimisticUpdate: (store) => {
          const session = store.getQuery(api.messaging.chat.getSession, guest.credentials!);
          if (session) store.setQuery(api.messaging.chat.getSession, guest.credentials!, { ...session, whatsappUpdates: on });
        },
      }).catch(() => undefined);
    },
  } : undefined;
  const isTyping = sending || transcript.isTyping;
  const holdingText = useHoldingReply(transcript.handoffAccepted ? undefined : transcript.pendingReplyMessageId, locale);
  const latestExchange = useMemo(() => latestExchangeFromMessages(messages), [messages]);
  const { suggestions, visibleSuggestions } = useChatSuggestions(guest.credentials?.sessionId ?? null, activePropertySlug, latestExchange);
  const handoff = useChatHandoff(mode, hydrated, guest.ensureSession);
  const viewport = useChatViewport(mode, open, mounted);
  const { chatMessagesRef, isTranscriptNearEnd } = viewport;
  const sessionKey = guest.credentials?.sessionId;
  const activeSession = useRef(sessionKey);
  useEffect(() => { activeSession.current = sessionKey; }, [sessionKey]);
  useEffect(() => () => { activeSubmission.current?.abort(); }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydration gate: the stored draft and client-only behaviour start after the server-matching first render
    setHydrated(true);
    let draft = readDraft();
    if (initialDraft && window.history.state?.guestChatPrefill !== initialDraft) {
      // A service link seeds this history entry once. Reloads use the guest's edits or explicit clear.
      if (draft?.text !== initialDraft) draft = { text: initialDraft };
      persistDraft(draft);
      try { window.history.replaceState({ ...window.history.state, guestChatPrefill: initialDraft }, ''); }
      catch { /* The service link still works when history writes are unavailable. */ }
    }
    pending.current = draft;
    setInput(draft?.text ?? '');
  }, [initialDraft]);
  useEffect(() => {
    if (!hydrated) return;
    // The box empties as soon as a message is sent; until the server has it, its text stays stored for a retry.
    if (!input && activeSubmission.current) return;
    const retry = pending.current;
    // A retry identifier belongs to the submitted text. Edits become a new message.
    if (retry && retry.text.trim() === input.trim() && input) persistDraft({ ...retry, text: input });
    else persistDraft(input ? { text: input } : null);
  }, [hydrated, input]);
  useEffect(() => {
    if (!open || villas) return;
    let active = true;
    void convex.query(api.catalog.properties.list, {}).then(rows => { if (active) setVillas(rows.map(({ slug, name }) => ({ slug, name }))); }).catch(() => undefined);
    return () => { active = false; };
  }, [convex, open, villas]);
  const latestAssistantIndex = messages.findLastIndex(message => message.role === 'assistant');
  const messageActionCards = useMemo(() => messages.map((message, index) => message.role !== 'assistant' ? { type: 'none' as const } : getChatActionCard({
    latestUserMessage: previousUserMessageFor(messages, index), guestMessages: messages.slice(0, index).filter(item => item.role === 'user').map(item => item.content),
    latestAssistantMessage: message.content, activePropertySlug, villas, actionHint: message.action,
  })), [messages, activePropertySlug, villas]);
  const latestActionCard = messageActionCards[latestAssistantIndex];
  const chatInputDisabled = !hydrated || isTyping || (!guest.ready || !guest.credentials || transcript.loading);
  const chatReturnHref = getSafeChatReturnTo(searchParams.get(CHAT_RETURN_TO_PARAM)) ?? localizeHref('/', locale);
  const openChat = useCallback(() => { setMounted(true); setOpen(true); }, []);
  const closeChat = useCallback(() => {
    setOpen(false);
    if (guest.credentials) void convex.mutation(api.messaging.chat.closeSession, { sessionId: guest.credentials.sessionId, guestToken: getStoredGuestToken(guest.credentials.sessionId)! }).catch(() => undefined);
    if (mode === 'page') router.replace(chatReturnHref);
  }, [convex, guest.credentials, mode, router, chatReturnHref]);
  const restartSession = guest.restartSession;
  const restartChat = useCallback(async () => {
    activeSubmission.current?.abort(); activeSubmission.current = null;
    pending.current = null; persistDraft(null); setInput(''); setServiceForMe(undefined); setSending(false); setSendError(null); setContactStatus('idle'); setOpen(true);
    await restartSession().catch(() => setContactStatus('error'));
  }, [restartSession]);
  // Opens once hydrated when the page asks for it (and again only if that request comes back).
  const autoOpen = initialOpen && hydrated;
  const [autoOpened, setAutoOpened] = useState(autoOpen);
  if (autoOpened !== autoOpen) {
    setAutoOpened(autoOpen);
    if (autoOpen) openChat();
  }
  // Mounted while open and through the close animation. Gated on hydration so the server render
  // (and hydration) of the page-mode chat stays unmounted, as before.
  if (open && hydrated && !mounted) setMounted(true);
  useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(() => setMounted(false), 220); return () => clearTimeout(timer);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && window.matchMedia('(min-width: 768px)').matches) closeChat();
    };
    window.addEventListener('keydown', onKeyDown); return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, closeChat]);
  const lastLength = useRef(0);
  const movedTo = useRef<number>(undefined);
  useEffect(() => {
    if (messages.length === lastLength.current) return;
    const transcript = chatMessagesRef.current;
    // What the guest just asked always comes into view, wherever they were reading. So does the answer while they are
    // still where their question put them: it can be there before the browser tells of that move.
    const follow = lastLength.current === 0 || isTranscriptNearEnd() || transcript?.scrollTop === movedTo.current || messages.slice(lastLength.current).some(message => message.role === 'user');
    lastLength.current = messages.length;
    if (!follow || !transcript) return;
    followTranscript(transcript);
    movedTo.current = transcript.scrollTop;
  }, [messages, chatMessagesRef, isTranscriptNearEnd]);
  async function saveContact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const contactHandle = selectedContactHandle(contactForm).trim();
    if (!contactForm.email.trim() && !contactHandle) return;
    setContactStatus('saving');
    try {
      const credentials = await guest.ensureSession(); if (!credentials) throw new Error('No session');
      await convex.mutation(api.messaging.chat.identifyVisitor, { sessionId: credentials.sessionId, email: contactForm.email || undefined,
        allowEmailFollowUp: contactForm.allowEmailFollowUp, phone: contactForm.preferredApp === 'whatsapp' ? contactHandle || undefined : undefined,
        contactApp: contactForm.preferredApp, contactHandle: contactHandle || undefined, guestToken: getStoredGuestToken(credentials.sessionId)! });
      if (activeSession.current === credentials.sessionId) setContactStatus('saved');
    } catch { setContactStatus('error'); }
  }
  async function sendMessage(value: string | ChatSuggestion) {
    const clean = (typeof value === 'string' ? value : value.text).trim();
    if (!clean || chatInputDisabled || !!activeSubmission.current) return;
    const preset = transcript.aiPaused ? undefined : suggestions.find(item => item.text === clean);
    const tapped = typeof value === 'string' ? undefined : preset?.id;
    const actionHint = resolveChatActionHint({ latestUserMessage: clean, activePropertySlug, villas, clickedSuggestionId: preset?.id }) ?? "none";
    const submission = new AbortController(); activeSubmission.current = submission; setSending(true); setSendError(null); setInput('');
    let sentSession: Id<"conversations"> | undefined;
    try {
      const deliver = async (credentials: GuestCredentials | null) => {
        if (!credentials) throw new Error('No session');
        sentSession = credentials.sessionId;
        const draft = pending.current;
        const retry = draft?.text.trim() === clean && draft.sessionId === sentSession && draft.clientMessageId ? draft : null;
        const clientMessageId = retry?.clientMessageId ?? crypto.randomUUID();
        const attendance = retry ? retry.serviceForMe : showServiceAttendance ? serviceForMe : undefined;
        pending.current = { text: clean, clientMessageId, sessionId: sentSession, serviceForMe: attendance }; persistDraft(pending.current);
        await convex.mutation(api.messaging.chat.sendMessage, { ...credentials, clientMessageId, content: clean, propertySlug: activePropertySlug, locale, actionHint, marketing: captureForBooking() ?? {},
          ...(tapped ? { suggestion: tapped } : {}), ...(attendance ? { serviceForMe: attendance } : {}) }, { optimisticUpdate: showSending });
        return credentials.sessionId;
      };
      const opened = guest.openSession();
      const first = opened ?? await guest.ensureSession();
      if (submission.signal.aborted) return;
      let delivered: Id<"conversations">;
      try {
        delivered = await deliver(first);
      } catch (error) {
        // The saved session has ended: open a new one and send it there.
        if (!opened || !invalidGuest(error) || submission.signal.aborted) throw error;
        const next = await guest.ensureSession();
        if (submission.signal.aborted) return;
        delivered = await deliver(next);
      }
      if (submission.signal.aborted || activeSession.current !== delivered) return;
      pending.current = null; persistDraft(null); setServiceForMe(undefined);
      if (preset) void convex.mutation(api.messaging.chatSuggestions.markClicked, { sessionId: delivered, suggestion: { source: 'static', suggestionId: preset.id }, guestToken: getStoredGuestToken(delivered)! }).catch(() => undefined);
    } catch (error) {
      if (submission.signal.aborted) return;
      setInput(clean);
      if (!sentSession || activeSession.current === sentSession) {
        const failure = error instanceof ConvexError ? error.data : null;
        if (failure?.code === 'MESSAGE_ID_CONFLICT') {
          // An older draft can carry the identifier of different text the server already accepted.
          pending.current = null;
          persistDraft({ text: clean });
        }
        setSendError(t(failure?.kind === 'RateLimited' ? 'sendRateLimited' : 'sendFailed'));
        await guest.recoverInvalidSession(error).catch(() => undefined);
      }
    } finally { if (activeSubmission.current === submission) { activeSubmission.current = null; setSending(false); } }
  }
  return { ...props, ...viewport, ...handoff, mode, open, hydrated, mounted, title: activePropertyName || resort.name, callbackAccepted: transcript.handoffAccepted, ensureCallbackSession: guest.ensureSession, callbackSessionId: sessionKey,
    chatHref: buildChatHref({ locale, pathname, propertySlug: activePropertySlug, search: searchParams.toString() }),
    hideFloatingTriggerOnMobile: !usesFloatingChatOnMobile(pathname), openChat, closeChat, restartChat,
    // Restart asks first whenever it would discard a transcript, a pending reply or an unsent draft.
    hasConversation: messages.length > 0 || isTyping || input.trim().length > 0,
    messages, messageActionCards, latestAssistantIndex, canShowMessageSuggestions: !isTyping && latestAssistantIndex >= 0 && latestAssistantIndex === messages.length - 1,
    visibleSuggestions, sendMessage, chatInputDisabled, isTyping, holdingText, hasLatestActionCard: !!latestActionCard && latestActionCard.type !== 'none',
    contactForm, setContactForm, contactStatus, saveContact, input, setInput, sendError, showServiceAttendance, serviceForMe, setServiceForMe, whatsappUpdates,
  };
}
