import { MESSAGE_LANGUAGE_NAMES } from "convex/shared/guestProfileOptions";
import { APPOINTMENT_MESSAGES, APPS, configFrom, configProblem, type NotificationConfig } from "convex/shared/notifications/types";
import { mergeSiteSettings } from "convex/shared/siteSettings";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { DAY_MS, resortDateTime, resortTodayIso } from "convex/shared/time";
import { addDaysIso } from "convex/shared/dates";
import { ConvexError } from "convex/values";
import { createRoot } from "react-dom/client";
import { AdminRail, AdminTabBar } from "@/components/admin/AdminNav";
import { AdminSettingsView } from "@/components/admin/AdminSettingsView";
import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { DidNotArrive } from "@/components/admin/notifications/DidNotArrive";
import { SubjectMessages } from "@/components/admin/notifications/SubjectMessages";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { enableLiveNavigation } from "./navigation-mock";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import "@/app.css";

/*
 * Settings › Notifications in the admin shell, and the message lists of the bookings desk, on an in-memory
 * server that refuses the way convex/notifications does. Every name and contact is invented. Query parameters:
 *   view=settings|bookings|sheet   the settings page (default), "Messages that did not arrive", or a booking's
 *                                  and an appointment's message lists
 *   state=off|on|paused            where sending is (off by default)
 *   role=owner|manager             who is signed in (owner by default)
 *   loading=1                      the reads of the messages never answer
 *   fail=save                      saving fails
 *   hang=start                     Start never answers
 *   desk=no                        the person doesn't see bookings here
 *   twins=1                        two guests with the same name
 *   times=crowded                  two messages about the arrival set to one moment
 *   news=1                         a guest to tell that their appointment is on again, and one who knew of it
 *   email=unset                    no app is set up: email lacks its key and sender, and returned emails go unnoticed
 *   theme=dark                     dark app theme
 * window.fixture.otherScreen() saves a change from "another screen".
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const role = params.get("role") === "manager" ? "manager" : "owner";
const view = params.get("view") ?? "settings";
const start = params.get("state") ?? "off";
const loading = params.has("loading");
const today = resortTodayIso(Date.now());
const at = (days: number, time: string) => resortDateTime(addDaysIso(today, days), time);
const guest = (name: string) => layoutMode ? `${name} ${LONG.name}` : name;

const access: StaffAccessView = {
  email: "owner@example.com", role, pendingInvitation: null, companyScope: role === "owner", branches: [], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: role === "owner", settings: role === "owner",
    bookings: true, services: true, customers: true, orders: true, chats: true, properties: true, roster: true, reports: true, marketing: role === "owner",
  },
};

let site = { ...mergeSiteSettings(null), revision: 0 };
const server = {
  on: start !== "off", since: start === "off" ? null : at(-2, "09:00"),
  paused: start === "paused" ? { at: at(0, "08:10"), by: "owner@example.com" } : null as { at: number; by: string } | null,
  revision: start === "off" ? 0 : 3,
  config: null as NotificationConfig | null,
};
const crowded = () => {
  const made = configFrom(undefined, site.bookingRules);
  made.messages.trip.times = [{ id: "first", n: 3, unit: "day", at: "09:00" }];
  return made;
};
/** window.fixture.setUpEmail() sets it up while the page is open. */
let emailSetUp = params.get("email") !== "unset";
const noEmail = () => !emailSetUp;
const config = () => server.config ?? (params.get("times") === "crowded" ? crowded() : configFrom(undefined, site.bookingRules));
const refused = (message: string) => new ConvexError({ code: "refused", message });
function write(expectedRevision: number, change: () => void) {
  if (expectedRevision !== server.revision) throw refused("These settings changed. Look at them again, then try once more.");
  change();
  server.revision += 1;
}

/* Two stays and an appointment in the next days, timed from the settings the way the engine would. */
const STAYS = [
  { bookingId: "stay-1", guestName: guest("Nora Field"), checkIn: 8, checkOut: 11 },
  { bookingId: "stay-2", guestName: guest(params.has("twins") ? "Nora Field" : "Sam Porter"), checkIn: 2, checkOut: 4 },
];
function upcoming({ about, draft }: { about: string; draft?: NotificationConfig }) {
  const rules = draft ?? config();
  const row = (message: keyof NotificationConfig["messages"], base: number, sign: number) => (rules.messages[message].on ? rules.messages[message].times ?? [] : []).map((time) => {
    const when = time.unit === "day" ? at(base + sign * time.n, time.at ?? "09:00") : at(base, "14:00") + sign * time.n * 3_600_000;
    const due = when > Date.now() && when < Date.now() + 7 * DAY_MS;
    return { message, at: due ? when : null, planned: when, note: due ? null : "after_its_time", instead: null, within: when < Date.now() + 7 * DAY_MS };
  }).filter((item) => item.within);
  if (about === "appointment") return [{ appointmentId: "visit-1", person: "visit-1", guestName: guest("Priya Stone"), service: "Aroma massage", start: at(3, "14:00"), messages: row("remind", 3, -1) }].filter((item) => item.messages.length);
  return STAYS.map((stay) => ({
    bookingId: stay.bookingId, person: stay.bookingId, guestName: stay.guestName, checkIn: addDaysIso(today, stay.checkIn), checkOut: addDaysIso(today, stay.checkOut),
    messages: about === "arrival"
      ? [...row("trip", stay.checkIn, -1), ...row("before", stay.checkIn, -1), ...row("arrive", stay.checkIn, -1)]
      : [...row("leave", stay.checkOut, -1), ...row("after", stay.checkOut, 1)],
  })).filter((item) => item.messages.length);
}

const held = start === "off" ? [] : [
  { id: "held-1", message: "before", state: "held", reason: "paused", at: at(0, "09:00"), createdAt: 0, locale: "de", contactAt: null, contacted: null, tries: [], last: null, bookingId: "stay-1", guestName: guest("Nora Field"), checkIn: addDaysIso(today, 3), checkOut: addDaysIso(today, 6), phone: "+66810000001", email: "nora@example.com" },
  { id: "held-2", message: "arrive", state: "held", reason: "paused", at: at(0, "09:30"), createdAt: 0, locale: "en", contactAt: null, contacted: null, tries: [], last: null, bookingId: "stay-2", guestName: guest("Sam Porter"), checkIn: today, checkOut: addDaysIso(today, 2), phone: null, email: null },
];
const failedTry = (app: string) => ({ app, at: at(0, "09:00"), state: "failed", code: "refused" });
const contacts = [
  { id: "failed-1", message: "arrive", bookingId: "stay-2", guestName: guest("Sam Porter"), contactAt: at(0, "15:00"), phone: "+66810000002", email: "sam@example.com" },
  { id: "failed-2", message: "confirmed", bookingId: "stay-3", guestName: guest("Lee Marsh"), contactAt: at(1, "09:00"), phone: null, email: null },
  { id: "failed-3", message: "remind", bookingId: null, appointmentId: "visit-1", appointments: [{ appointmentId: "visit-1", service: "Aroma massage", start: at(1, "14:00") }], guestName: guest("Priya Stone"), contactAt: at(1, "10:00"), phone: "+66810000003", email: "priya@example.com" },
].map((row) => ({ person: row.id, state: "failed", reason: null as string | null, at: at(0, "09:00"), createdAt: 0, locale: "en", contacted: null, last: null, tries: [failedTry("email")], ...row }));
const emails = [
  { id: "mail-1", kind: "notification", message: "arrive", sourceId: "stay-2", bookingId: "stay-2", guestName: guest("Sam Porter"), checkIn: today, recipient: "sam@example.com", issue: "The email provider refused it. Try again later.", attempts: 4, endedAt: at(0, "09:05"), canResend: true, needsProviderCheck: false, lastResend: null },
  { id: "mail-2", kind: "owner_confirmed", message: null, sourceId: "stay-4", bookingId: "stay-4", guestName: guest("Kim Rowe"), checkIn: addDaysIso(today, 9), recipient: "owner@example.com", issue: "The email did not go out.", attempts: 4, endedAt: at(-1, "18:00"), canResend: true, needsProviderCheck: false, lastResend: null },
];
const stuck = [{ id: "stuck-1", message: "changed", state: "due", reason: null, at: at(0, "08:00"), createdAt: 0, locale: "en", contactAt: null, contacted: null, last: null, tries: [] as object[], person: "stuck-1", bookingId: "stay-5", guestName: guest("Ari Lane"), phone: "+66810000004", email: null }];
if (params.has("news")) contacts.push({ ...contacts[2]!, id: "failed-4", person: "failed-4", message: "booked", reason: "off", guestName: guest("Mika Dale"), tries: [] });
const state = { stuck: [...stuck], held: [...held], contacts: [...contacts], emails: [...emails], tests: [] as unknown[] };

const sent = (app: string, days: number, time: string, result = "sent") => ({ app, at: at(days, time), state: result, code: null });
const job = (id: string, message: string, days: number, time: string, patch: object = {}) =>
  ({ id, message, state: "sent", reason: null, at: at(days, time), createdAt: 0, locale: "en", contactAt: null, contacted: null, tries: [sent("email", days, time)], ...patch });
function forSubject({ subjectType }: { subjectType: string }) {
  if (subjectType === "appointment") return {
    on: true, paused: false, messagesOff: false, emails: [],
    messages: [params.has("news") ? job("a1", "booked", -1, "11:05", { state: "skipped", reason: "unchanged", tries: [] }) : job("a1", "booked", -1, "11:05")],
    coming: [{ message: "remind", at: at(1, "10:00"), planned: at(1, "10:00"), note: null, instead: null }, { message: "remind", at: at(2, "12:00"), planned: at(2, "12:00"), note: null, instead: null }],
  };
  return {
    on: server.on, paused: server.paused !== null, messagesOff: false,
    emails: [{ kind: "stay_confirmed", state: "sent", at: at(-6, "10:00") }],
    messages: server.on ? [
      job("s1", "trip", -1, "09:00"),
      job("s2", "before", 0, "09:00", { state: "failed", tries: [{ app: "email", at: at(0, "09:00"), state: "failed", code: "refused" }] }),
      job("s3", "changed", -1, "16:00", { state: "skipped", reason: "replaced", tries: [] }),
    ] : [],
    coming: server.on ? [
      { message: "arrive", at: at(2, "09:00"), planned: at(2, "09:00"), note: null, instead: null },
      { message: "leave", at: at(4, "18:00"), planned: at(4, "18:00"), note: null, instead: null },
      { message: "pay", at: null, planned: at(1, "10:00"), note: "nothing_to_say", instead: null },
    ] : [],
  };
}

const PREVIEW: Record<string, string> = { en: "See you soon", de: "Bis bald", th: "แล้วพบกัน", ja: "まもなくお会いします", "zh-CN": "期待与您相见" };
const preview = ({ message, locale }: { message: string; locale: keyof typeof MESSAGE_LANGUAGE_NAMES }) => ({
  subject: `${PREVIEW[locale] ?? PREVIEW.en} · Sample Villa`,
  title: "Sample",
  blocks: [
    { type: "text", text: "Hi Sample Guest," },
    { type: "text", text: (APPOINTMENT_MESSAGES as readonly string[]).includes(message) ? "Your massage is on Sat 9 Jan at 14:00." : `Your stay at Sample Villa starts on Fri 8 Jan. (${MESSAGE_LANGUAGE_NAMES[locale]})` },
    { type: "rows", rows: [["Check-in", "from 14:00"], ["Address", "1 Sample Road"]] },
    { type: "button", label: "My trip" },
    { type: "text", text: "Questions? Reply to this email.", muted: true },
  ],
});

registerFixtureFunctions({
  queries: {
    "settings/settings:get": () => site,
    "settings/settings:setupChecklist": () => undefined,
    "notifications/settings:get": () => loading ? undefined : {
      on: server.on, since: server.since, paused: server.paused, revision: server.revision, updatedAt: null, updatedBy: null, config: config(), desk: params.get("desk") !== "no",
      apps: APPS.map((id) => {
        const ready = id === "email" && !noEmail();
        return { id, ready, code: ready ? null : "not_set_up", keys: id === "email" && !ready && role === "owner" ? ["RESEND_API_KEY", "EMAIL_FROM"] : [], tells: id !== "email" };
      }), returnsUnnoticed: noEmail() && role === "owner",
    },
    "notifications/admin:upcoming": upcoming,
    "notifications/admin:preview": preview,
    "notifications/admin:problems": () => ({
      failed: state.contacts, stuck: state.stuck, held: server.on ? state.held : [], more: { failed: false, stuck: false, held: false }, paused: server.paused !== null,
    }),
    "notifications/admin:forSubject": forSubject,
    "bookings/guestEmailDelivery:failed": () => state.emails,
    "audit/history:list": () => [],
  },
  mutations: {
    "notifications/settings:start": ({ expectedRevision }: { expectedRevision: number }) => params.get("hang") === "start" ? new Promise<void>(() => {}) : write(expectedRevision, () => Object.assign(server, { on: true, since: Date.now(), paused: null })),
    "notifications/settings:stop": ({ expectedRevision }: { expectedRevision: number }) => write(expectedRevision, () => { Object.assign(server, { on: false, since: null, paused: null }); state.held = []; }),
    "notifications/settings:pause": ({ expectedRevision }: { expectedRevision: number }) => write(expectedRevision, () => { server.paused = { at: Date.now(), by: "owner@example.com" }; }),
    "notifications/settings:resume": ({ expectedRevision }: { expectedRevision: number }) => write(expectedRevision, () => { server.paused = null; }),
    "notifications/settings:save": ({ expectedRevision, config: next }: { expectedRevision: number; config: NotificationConfig }) => {
      if (params.get("fail") === "save") throw new Error("Server Error");
      const problem = configProblem(next);
      if (problem) throw new ConvexError({ code: "invalid_input", message: problem });
      // As the server: a message left out stays as it is now.
      write(expectedRevision, () => { server.config = { ...next, messages: { ...config().messages, ...next.messages } }; });
    },
    "notifications/admin:decideHeld": ({ ids }: { ids: string[] }) => { state.held = state.held.filter((row) => !ids.includes(row.id)); },
    "notifications/admin:contacted": ({ id }: { id: string }) => {
      // As the server: an email of a message staff told the guest about themselves is not offered again.
      const told = [...state.contacts, ...state.stuck].find((row) => row.id === id);
      state.emails = state.emails.filter((email) => !(told && email.kind === "notification" && email.sourceId === told.bookingId && email.message === told.message));
      state.contacts = state.contacts.filter((row) => row.id !== id);
      state.stuck = state.stuck.filter((row) => row.id !== id);
    },
    "bookings/guestEmailDelivery:resend": ({ id }: { id: string }) => { state.emails = state.emails.filter((row) => row.id !== id); },
    "settings/settings:update": ({ bookingRules, email }: { bookingRules?: object; email?: object }) => {
      site = { ...site, revision: site.revision + 1, bookingRules: { ...site.bookingRules, ...bookingRules }, email: { ...site.email, ...email } };
    },
  },
  actions: {
    "notifications/admin:sendTest": async (args: unknown) => { state.tests.push(args); return { ok: true, code: null }; },
  },
});

Object.assign(window, {
  fixture: {
    setUpEmail() { emailSetUp = true; notifyFixtureStore(); },
    otherScreen() { server.config = { ...config(), gapHours: 4 }; server.revision += 1; notifyFixtureStore(); },
    server() { return { ...server, config: config(), bookingRules: site.bookingRules, tests: state.tests }; },
  },
});

function Page() {
  if (view === "bookings") return <div className="mx-auto grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-4 p-4"><DidNotArrive /></div>;
  if (view === "sheet") return (
    <div className="mx-auto grid max-w-[30rem] grid-cols-[minmax(0,1fr)] gap-4 p-4">
      <h2 className="text-lg font-semibold">Nora Field · stay</h2>
      <SubjectMessages subjectType="stay" subjectId="stay-1" />
      <h2 className="text-lg font-semibold">Priya Stone · massage</h2>
      <SubjectMessages subjectType="appointment" subjectId="visit-1" />
    </div>
  );
  return <AdminSettingsView />;
}

enableLiveNavigation();
createRoot(document.getElementById("root")!).render(
  <StaffAccessProvider access={access}>
    <ConfirmProvider>
      <SidebarProvider className="min-h-dvh bg-background text-foreground [--admin-tab-bar:3.8125rem] md:[--admin-tab-bar:0px]" data-fixture-ready="">
        <AdminSidebar userEmail={access.email ?? undefined} />
        <AdminRail />
        <SidebarInset className="min-h-0 min-w-0">
          <header className="flex min-h-16 items-center border-b border-border px-4"><h1 className="font-serif text-2xl font-semibold">{view === "settings" ? "Settings" : "Bookings"}</h1></header>
          <main className="flex-1"><Page /></main>
          <AdminTabBar />
        </SidebarInset>
      </SidebarProvider>
    </ConfirmProvider>
  </StaffAccessProvider>,
);
