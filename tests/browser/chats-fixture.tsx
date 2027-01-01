// The real Chats screen (ChatsView) on an in-memory inbox; no backend connection or writes.
import type { Id } from "convex/_generated/dataModel";
import type { LinePushQuota } from "convex/shared/lineQuota";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ChatsView } from "@/components/admin/ChatsView";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AdminMessage, AdminSession, AdminSessionStatus } from "@/components/admin/admin-chat-types";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { chatTimesBackend } from "./chat-times-backend";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import { enableLiveNavigation } from "./navigation-mock";
import { byRole, bySelector, playScenario, press, typeText, waitFor } from "./scenario-play";
import "@/app.css";

/*
 * Three guests wait in "Needs you" (newest first: Anna on the web, Somchai on LINE, Kenji on
 * WhatsApp) and Marta's Instagram chat is In progress with a follow-up. Every mutation the page
 * sends is appended to window.fixtureCalls as [name, args].
 * Marketing where staff are (?scenario=, add &session=chat-ploy on phones): Ploy asks on LINE for an
 * April promotion, with SONGKRAN15 and three more coupons, published links and the review link saved.
 *   scenario=reply-insert-menu       the reply box's Insert menu open on Coupon…
 *   scenario=reply-coupon-inserted   SONGKRAN15 and its link added to the reply, "Added" showing
 *   scenario=reply-link-menu         Insert › Tracked link… with this chat's LINE links first
 *   scenario=reply-taps              the same data with nothing played, for specs that tap for real
 * "Free times" answers from ./chat-times-backend. ?mayNotBook signs in a manager whose own list has no "book"; ?theme=dark.
 */
enableLiveNavigation();
const now = Date.now();
const MIN = 60_000;
const calls: Array<[string, unknown]> = [];
(window as unknown as { fixtureCalls: typeof calls }).fixtureCalls = calls;

type Row = AdminSession & { messages: AdminMessage[] };
let messageSeq = 0;
function messages(...lines: Array<[AdminMessage["role"], string, number]>): AdminMessage[] {
  return lines.map(([role, content, minutesAgo]) => ({
    _id: `msg-${++messageSeq}` as Id<"messages">,
    role,
    content,
    timestamp: now - minutesAgo * MIN,
  }));
}
function row(session: Omit<AdminSession, "isActive" | "createdAt"> & { messages: AdminMessage[] }): Row {
  const latest = session.messages.at(-1);
  const latestGuest = session.messages.filter((message) => message.role === "user").at(-1);
  return {
    isActive: false,
    createdAt: now - 3 * 60 * MIN,
    adminStatus: "open",
    latestMessage: latest,
    latestMessageAt: latest?.timestamp,
    latestGuestMessageId: latestGuest?._id,
    messageCount: session.messages.length,
    ...session,
  };
}

const sessions: Row[] = [
  row({
    _id: "chat-anna" as Id<"conversations">,
    channel: "web",
    visitorName: "Anna Müller",
    visitorEmail: "anna.mueller@example.com",
    visitorPhone: "+49 151 2345 6789",
    visitorId: "visitor_8f2c41d0",
    propertyName: "Tideglass Pool Residence",
    propertySlug: "tideglass",
    currentPath: "/villas/tideglass",
    referrer: "https://www.google.com/",
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Safari/605.1.15",
    timeZone: "Europe/Berlin",
    browserLanguage: "de-DE",
    viewportSize: "1440×900",
    screenSize: "2880×1800",
    platform: "MacIntel",
    lastSeenAt: now - 4 * MIN,
    needsReply: true,
    inboxState: "needs_staff",
    inboxReason: "staff_reply",
    messages: messages(
      ["user", "Is the pool heated in December?", 20],
      ["assistant", "Yes, the pool is heated all year to about 29 °C.", 19],
      ["user", "Perfect, thank you! That's all I needed.", 3],
    ),
  }),
  row({
    _id: "chat-somchai" as Id<"conversations">,
    channel: "line",
    visitorName: "Somchai P.",
    channelRecipientId: "U6fdfe1d14a4c4820a62bb00a2e784205",
    propertyName: "Garden Villa",
    needsReply: true,
    inboxState: "needs_staff",
    inboxReason: "handoff",
    messages: messages(["user", "Is breakfast included for four people?", 9]),
  }),
  row({
    _id: "chat-kenji" as Id<"conversations">,
    channel: "whatsapp",
    visitorName: "Kenji Watanabe",
    visitorPhone: "+81 90 1234 5678",
    propertyName: "Tideglass Pool Residence",
    needsReply: true,
    inboxState: "needs_staff",
    inboxReason: "staff_reply",
    messages: messages(["user", "Can we check in at 11 am on Friday?", 14]),
  }),
  row({
    _id: "chat-marta" as Id<"conversations">,
    channel: "instagram",
    visitorName: "Marta Silva",
    visitorContactApp: "instagram",
    visitorContactHandle: "@marta.travels",
    needsReply: false,
    inboxState: "processing",
    inboxReason: "follow_up",
    aiPaused: true,
    staffTask: "Confirm the airport pickup time with the driver.",
    messages: messages(["user", "Could someone pick us up at 6 pm?", 40], ["assistant", "Staff will confirm shortly.", 39]),
  }),
];

const scenario = new URLSearchParams(location.search).get("scenario");
if (scenario?.startsWith("reply-")) {
  sessions.unshift(row({
    _id: "chat-ploy" as Id<"conversations">,
    channel: "line",
    visitorName: "Ploy Srisuk",
    channelRecipientId: "U2b7c0e5d9f1a4c8e9b3d6f0a1c2e4b6d",
    propertyName: "Garden Villa",
    needsReply: true,
    inboxState: "needs_staff",
    inboxReason: "handoff",
    messages: messages(
      ["user", "Hi! We're two adults, three nights in mid April.", 4],
      ["user", "Any promotion for April?", 2],
    ),
  }));
}

// ?layout (layout suite): long names, emails, villa names and Thai text, and two more waiting guests.
if (layoutMode) {
  Object.assign(sessions[0]!, { visitorName: LONG.name, visitorEmail: LONG.email, propertyName: LONG.property, currentPath: `/villas/${LONG.token}` });
  sessions.push(
    row({ _id: "chat-long-thai" as Id<"conversations">, channel: "line", visitorName: LONG.thaiName, channelRecipientId: LONG.token, propertyName: LONG.property, needsReply: true, inboxState: "needs_staff", inboxReason: "handoff", messages: messages(["user", LONG.thaiMessage, 2]) }),
    row({ _id: "chat-long-email" as Id<"conversations">, channel: "web", visitorName: LONG.email, visitorEmail: LONG.email, needsReply: true, inboxState: "needs_staff", inboxReason: "staff_reply", messages: messages(["user", `${LONG.title} ${LONG.token}`, 1]) }),
  );
}

const byId = (id: string) => {
  const session = sessions.find((candidate) => candidate._id === id);
  if (!session) throw new Error("Session not found");
  return session;
};
function view(row: Row): AdminSession {
  const session: Partial<Row> = { ...row };
  delete session.messages;
  return session as AdminSession;
}

function finishWithoutReply(session: Row) {
  Object.assign(session, {
    needsReply: false,
    adminStatus: "resolved" satisfies AdminSessionStatus,
    inboxState: "done",
    inboxReason: "no_reply_needed",
    resolutionSource: "manual",
    resolvedAt: Date.now(),
    staffTask: undefined,
  });
}

function matches(session: Row, status: string, adminStatus: string) {
  const state = session.adminStatus ?? "open";
  if (adminStatus === "done") return state !== "open";
  if (state !== adminStatus) return false;
  if (status === "needs_reply") return session.needsReply === true;
  if (status === "in_progress") return session.inboxState === "processing";
  return true;
}

function record(name: string, args: unknown) {
  calls.push([name, args]);
  cache.clear();
}

// Real Convex hands back the same object until the data changes; ChatsView's effects rely on that.
const cache = new Map<string, unknown>();
function stable<A>(name: string, compute: (args: A) => unknown) {
  return (args: A) => {
    const key = `${name}:${JSON.stringify(args)}`;
    if (!cache.has(key)) cache.set(key, compute(args));
    return cache.get(key);
  };
}

// What the reply box's Insert menu offers in the scenarios: coupons a guest can use today (two with a
// live link) and published links, LINE ones first for Ploy.
const shareables = {
  coupons: [
    { _id: "fxcpn000001", code: "SONGKRAN15", benefit: { kind: "percent", percent: 1500 }, bookTo: "2027-04-16", linkSlug: "songkran" },
    { _id: "fxcpn000002", code: "WELCOME500", benefit: { kind: "fixed", amount: 50_000 }, linkSlug: null },
    { _id: "fxcpn000003", code: "SPAWEEK20", benefit: { kind: "percent", percent: 2000 }, bookTo: "2027-04-30", linkSlug: "spa-week" },
    { _id: "fxcpn000004", code: "LONGSTAY10", benefit: { kind: "percent", percent: 1000 }, linkSlug: null },
  ],
  links: [
    { _id: "fxlnk000001", slug: "ig-bio", name: "Instagram bio", campaignName: "Instagram bio", source: "instagram", couponCode: null },
    { _id: "fxlnk000002", slug: "songkran", name: "Songkran LINE post", campaignName: "Songkran spa week", source: "line", couponCode: "SONGKRAN15" },
    { _id: "fxlnk000003", slug: "fb-april", name: "April villa carousel", campaignName: "April Facebook ads", source: "facebook", couponCode: null },
    { _id: "fxlnk000004", slug: "line-menu", name: "LINE rich menu", campaignName: "LINE OA", source: "line", couponCode: null },
    { _id: "fxlnk000005", slug: "spa-week", name: "Spa week poster", campaignName: "Songkran spa week", source: "print", couponCode: "SPAWEEK20" },
  ],
};
if (scenario?.startsWith("reply-")) {
  // One object: the picker reads it again on every draw.
  const answers = { more: false, facts: [
    { factId: "fact-breakfast", title: "Breakfast", body: "Breakfast is served from 7:00 to 10:00 and is not in the villa price.", terms: "breakfast food morning" },
    { factId: "fact-pool", title: "Pool heating", body: "The pool is heated from November to February.", terms: "pool warm heated", villa: "Garden Villa" },
  ] };
  registerFixtureFunctions({
    queries: {
      "concierge/businessFacts:forReply": () => answers,
      "marketing/touchpoints:shareables": () => shareables,
      "settings/googleReviews:reviewRequestLink": () => "https://g.page/r/CaUrAlIsCoVe/review",
    },
  });
}

registerFixtureFunctions({ queries: chatTimesBackend(notifyFixtureStore) });

registerFixtureFunctions({
  queries: {
    "messaging/adminChat:lastSeen": stable("lastSeen", () => []),
    "messaging/adminChat:listSessions": stable("list", (args: {
      status: string; adminStatus: string; searchQuery?: string;
      paginationOpts: { cursor: string | null }; retryKey?: string;
    }) => {
      const pageFailure = new URLSearchParams(location.search).has("pageFailure");
      const older = Boolean(args.paginationOpts.cursor);
      if (pageFailure && older && !args.retryKey) throw new Error("Older page unavailable");
      const matched = sessions
        .filter(session => matches(session, args.status, args.adminStatus))
        .filter(session => !args.searchQuery || (session.visitorName ?? "").toLowerCase().includes(args.searchQuery.toLowerCase()))
        .sort((a, b) => (b.latestMessageAt ?? 0) - (a.latestMessageAt ?? 0));
      const hasOlder = pageFailure && !older && matched.length > 1;
      return {
        sessions: (older ? matched.slice(1) : hasOlder ? matched.slice(0, 1) : matched).map(view),
        continueCursor: hasOlder ? "older" : null,
        isDone: !hasOlder,
      };
    }),
    "messaging/adminChat:getSessionDetail": stable("detail", ({ sessionId }: { sessionId: string }) => {
      const session = byId(sessionId);
      return {
        session: view(session),
        replyWindow:
          session.channel === "web" || session.channel === "line"
            ? { applies: false }
            : { applies: true, lastGuestMessageAt: session.latestMessageAt, closesAt: now + 20 * 60 * MIN },
        lineEvents: [],
        facebookEvents: [],
        whatsappEvents: [],
        instagramEvents: [],
      };
    }),
    "messaging/adminChat:listTranscriptMessages": stable("transcript", ({ sessionId }: { sessionId: string }) => [...byId(sessionId).messages].reverse()),
    // The ⋯ menu's dialogs: a week of chat quality, and an SMS pilot with one route and one guest.
    "messaging/adminChat:chatQuality": stable("quality", () => ({
      sampled: 40, limit: 500, answered: 31, handoffs: 8, repeated: 3, observedAnswers: 28, duplicateAnswers: 0, uncertain: 1, failed: 0,
      reviewed: 10, supported: 9, completedWaits: 7, waitP50: 6 * MIN, waitP90: 18 * MIN, unknowns: { resolvedWithFact: 2, sampled: 5, capped: false },
    })),
    "messaging/smsPilot:getPilotConfig": stable("smsConfig", () => ({
      replyEnabled: false, inboundEnabled: false, credentialsConfigured: false,
      senders: [{ address: "+6621234567", capability: "two_way" }], defaultSender: "+6621234567",
      allowedUrlDomains: [], helpContact: null, wording: { version: "sms-pilot-v1", text: "Consent wording" },
    })),
    "messaging/smsPilot:listConsentedContacts": stable("smsContacts", () => [{
      _id: "consent-hana", accountAddress: "+6621234567", phoneE164: "+66812345678", status: "opted_in", source: "in_person",
      wordingVersion: "sms-pilot-v1", guestName: "Hana Tanaka", customerId: null, recordedBy: "staff@example.com",
      createdAt: now - 60 * MIN, updatedAt: now - 60 * MIN, senderCapability: "two_way", senderConfigured: true, existingSessionId: null,
    }]),
  },
  mutations: {
    "messaging/adminChat:setSessionStatus": (args: { sessionId: string; status: AdminSessionStatus }) => {
      record("setSessionStatus", args);
      const session = byId(args.sessionId);
      if (args.status === "resolved") finishWithoutReply(session);
      else if (args.status === "archived") Object.assign(session, { adminStatus: "archived", inboxState: "done", needsReply: false });
      else Object.assign(session, { adminStatus: "open", inboxState: "processing", staffTask: session.staffTask ?? "Review conversation", resolutionSource: undefined });
      return null;
    },
    "messaging/adminChat:settleGuestMessage": (args: { sessionId: string; messageId: string }) => {
      record("settleGuestMessage", args);
      finishWithoutReply(byId(args.sessionId));
      return null;
    },
    "messaging/adminChat:setAiPaused": (args: { sessionId: string; paused: boolean }) => {
      record("setAiPaused", args);
      byId(args.sessionId).aiPaused = args.paused;
      return null;
    },
    "messaging/adminChat:setKeepWithStaff": (args: { sessionId: string; keep: boolean }) => {
      record("setKeepWithStaff", args);
      byId(args.sessionId).keepWithStaff = args.keep;
      return null;
    },
    "messaging/adminChat:setStaffTask": (args: { sessionId: string; task: string | null }) => {
      record("setStaffTask", args);
      byId(args.sessionId).staffTask = args.task ?? undefined;
      return null;
    },
    // Start SMS waits for the spec to answer: window.fixtureSmsStart.resolve() opens Marta's chat,
    // .reject() fails it.
    "messaging/smsPilot:startSmsFollowUp": (args: { consentId: string }) => {
      record("startSmsFollowUp", args);
      return new Promise((resolve, reject) => {
        Object.assign(window, { fixtureSmsStart: { resolve: () => resolve({ sessionId: "chat-marta" }), reject: () => reject(new Error("Delayed start failed")) } });
      });
    },
    "messaging/adminChat:deleteArchivedSession": (args: { sessionId: string }) => {
      record("deleteArchivedSession", args);
      sessions.splice(sessions.indexOf(byId(args.sessionId)), 1);
      return null;
    },
  },
  actions: {
    "messaging/channels/line:getPushQuota": ({ sessionId }: { sessionId?: string }): LinePushQuota => {
      if (!sessionId || byId(sessionId).channel !== "line") return { state: "unconfigured" };
      return { state: "unlimited", used: 42, fetchedAt: now };
    },
  },
});

document.documentElement.classList.toggle("dark", new URLSearchParams(location.search).get("theme") === "dark");
const limited: StaffAccessView | null = !new URLSearchParams(location.search).has("mayNotBook") ? null : {
  email: "ploy@auraliscove.co", role: "manager", pendingInvitation: null, companyScope: false, branches: [], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES, ownList: true, customerPermissions: ["openAll", "note"],
  capabilities: { checkout: true, approve: true, operations: true, manageTeam: false, settings: false, bookings: true, services: true, customers: true, orders: true, chats: true, properties: true, roster: true, reports: true, marketing: false },
};
const As = ({ children }: { children: ReactNode }) => limited ? <StaffAccessProvider access={limited}>{children}</StaffAccessProvider> : children;

createRoot(document.getElementById("root")!).render(
  <As>
  <ConfirmProvider>
    {/* The admin shell's sidebar provides this in the app. */}
    <TooltipProvider delayDuration={0}>
    <div data-fixture-ready className="flex flex-col bg-background" style={{ height: "100dvh" }}>
      <ChatsView />
    </div>
    </TooltipProvider>
  </ConfirmProvider>
  </As>,
);

// Open the reply box's Insert menu once Ploy's chat and its transcript are on screen.
const openInsert = async () => {
  const trigger = await waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('[data-testid="reply-insert"]');
    return button && !button.disabled ? button : null;
  });
  press(trigger);
};
if (scenario === "reply-insert-menu") playScenario([openInsert, async () => press(await waitFor(byRole("menuitem", "Coupon…")), "touch")]);
if (scenario === "reply-link-menu") playScenario([openInsert, async () => press(await waitFor(byRole("menuitem", "Tracked link…")), "touch")]);
if (scenario === "reply-coupon-inserted") {
  playScenario([
    async () => {
      // Staff had started the reply; the coupon goes after it.
      const box = await waitFor(bySelector<HTMLTextAreaElement>("#admin-reply-desktop, #admin-reply-mobile"));
      typeText(box, "Yes! Book by 16 April with this code for 15% off:");
    },
    openInsert,
    async () => press(await waitFor(byRole("menuitem", "Coupon…")), "touch"),
    async () => press(await waitFor(byRole("menuitem", "SONGKRAN15"))),
  ]);
}
