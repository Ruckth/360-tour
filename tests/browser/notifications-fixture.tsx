import { ALL_TEXTS, isTextLanguage, readAs, textName } from "convex/notifications/private/whatsapp/template";
import { TEXTS, type Text, type TextId } from "convex/notifications/private/whatsapp/texts";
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
 *   whatsapp=connected|waiting|ready|on|refused|unread|sitemissing|unknown|stale|some|nottaken
 *                                  how far WhatsApp is (not set up by default). `on`: also turned on. `refused`: on,
 *                                  with one text refused and one changed at Meta. `unread`: on, but Meta refused the key
 *                                  at the last look. `sitemissing`: connected, without the website's address.
 *                                  `unknown`: the texts were sent, but Meta refused the key and never told us anything.
 *                                  `stale`: on, but Meta last answered 3 days ago. `some`: on, with one English text
 *                                  approved, the German ones refused and the others waiting. `nottaken`: on, and Meta
 *                                  did not take two texts, so they can be sent again
 *   meta=silent|refuses            Meta never answers a check; or it does not take a text that is sent again
 *   unsure=1                       a message nobody can tell the fate of (`only`: no others)
 *   line=ready|on|low|out|noid     the resort's LINE is set up. `on`: also turned on. `low`, `out`: on, with few or no free
 *                                  messages left. `noid`: the resort's LINE ID is missing
 *   ended=1                        the stay's LINE updates ended, as its contact changed
 *   staff=failed                   staff messages that didn't arrive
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
  made.messages.trip = { ...made.messages.trip, on: true, times: [{ id: "first", n: 3, unit: "day", at: "09:00" }] };
  return made;
};
/* WhatsApp: our real texts, on a Meta that only this page knows. */
type TextState = "no_site" | "not_sent" | "waiting" | "approved" | "refused" | "changed";
const stage = params.get("whatsapp") ?? "none";
const turnedOn = ["on", "refused", "unread", "stale", "some", "nottaken"].includes(stage), texted = turnedOn || stage === "waiting" || stage === "ready";
const NOT_TAKEN = "meta_2388043";
const whatsapp = {
  askedAt: texted ? at(-5, "09:30") : stage === "unknown" ? at(0, "09:30") : null, readAt: texted ? at(stage === "stale" ? -3 : 0, "09:12") : null, checks: 0,
  readCode: stage === "unread" || stage === "unknown" ? "no_access" : stage === "stale" ? "no_answer" : null,
  states: ALL_TEXTS.map(({ id, language }) => {
    const text: Text = TEXTS[id];
    if (stage === "some") return id === "stay_confirmed" && language === "en" ? { state: "approved" as TextState, code: null as string | null } : language === "de" ? { state: "refused" as TextState, code: "promotional" } : { state: "waiting" as TextState, code: null };
    if (stage === "nottaken" && id === "stay_after" && (language === "de" || language === "fr")) return { state: "refused" as TextState, code: NOT_TAKEN };
    if (stage === "refused" && id === "stay_after" && language === "de") return { state: "refused" as TextState, code: "promotional" as string | null };
    if (stage === "refused" && id === "stay_leave" && language === "fr") return { state: "changed" as TextState, code: null };
    if (stage === "sitemissing" && (text.button === "trip" || text.button === "pay")) return { state: "no_site" as TextState, code: null };
    return { state: (!texted ? "not_sent" : stage === "waiting" ? "waiting" : "approved") as TextState, code: null as string | null };
  }),
};
const lineStage = params.get("line") ?? "none";
const lineSetUp = lineStage !== "none", lineOn = ["on", "low", "out"].includes(lineStage);
const lineLeft = lineStage === "low" ? 12 : lineStage === "out" ? 0 : 212;
const whatsappKeys = stage !== "none";
const whatsappCode = () => !whatsappKeys ? "not_set_up" : whatsapp.askedAt === null ? "texts_not_sent" : whatsapp.readAt === null ? "texts_not_known" : Date.now() - whatsapp.readAt > 48 * 3_600_000 ? "texts_not_read" : whatsapp.states.some(({ state }) => state === "approved") ? null : "texts_not_approved";
const overview = () => ({
  code: whatsappCode(), keys: whatsappKeys, askedAt: whatsapp.askedAt, readAt: whatsapp.readAt, readCode: whatsapp.readCode,
  checkedAt: whatsapp.askedAt === null ? null : (whatsapp.readAt ?? whatsapp.askedAt) + whatsapp.checks,
  missing: whatsapp.states.filter(({ state, code }) => state === "not_sent" || code?.startsWith("meta_")).length,
  texts: ALL_TEXTS.map(({ id, language }, index) => {
    return {
      id, language, name: textName(id), ...whatsapp.states[index],
      ...readAs(id, language),
    };
  }),
});
/** As the server's action: one text after the other. */
function askMeta(index = 0) {
  const next = whatsapp.states.findIndex(({ state }, i) => i >= index && state === "not_sent");
  if (next < 0) return;
  whatsapp.states[next] = params.get("meta") === "refuses" ? { state: "refused", code: NOT_TAKEN } : { state: "waiting", code: null };
  if (next % 6 === 0) notifyFixtureStore();
  window.setTimeout(() => { askMeta(next + 1); notifyFixtureStore(); }, 15);
}
const settings = () => {
  const made = configFrom(undefined, site.bookingRules);
  return { ...made, allowed: { ...made.allowed, ...(turnedOn ? { whatsapp: true } : {}), ...(lineOn ? { line: true } : {}) } };
};
const config = () => server.config ?? (params.get("times") === "crowded" ? crowded() : settings());
/** window.fixture.setUpEmail() sets it up while the page is open. */
let emailSetUp = params.get("email") !== "unset";
const noEmail = () => !emailSetUp;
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
const unsure = !params.has("unsure") ? [] : [
  { id: "unsure-1", person: "unsure-1", message: "arrive", state: "unsure", reason: null, at: at(0, "09:00"), createdAt: 0, locale: "fr", contactAt: at(0, "14:00"), contacted: null, last: null, tries: [{ app: "whatsapp", at: at(0, "09:00"), state: "unsure", code: "no_answer" }], bookingId: "stay-6", guestName: guest("Mia Laurent"), checkIn: today, checkOut: addDaysIso(today, 3), phone: "+66810000006", email: "mia@example.com" },
  { id: "unsure-2", person: "unsure-2", message: "remind", state: "unsure", reason: null, at: at(0, "09:30"), createdAt: 0, locale: "de", contactAt: at(0, "16:00"), contacted: null, last: null, tries: [{ app: "whatsapp", at: at(0, "09:30"), state: "unsure", code: "no_answer" }], bookingId: null, appointmentId: "visit-2", appointments: [{ appointmentId: "visit-2", service: "Thai massage", start: at(1, "11:00") }], guestName: guest("Jonas Berg"), phone: "+66810000007", email: null },
];
const only = params.get("unsure") === "only";
const emails = [
  { id: "mail-1", kind: "notification", message: "arrive", sourceId: "stay-2", bookingId: "stay-2", guestName: guest("Sam Porter"), checkIn: today, recipient: "sam@example.com", issue: "The email provider refused it. Try again later.", attempts: 4, endedAt: at(0, "09:05"), canResend: true, needsProviderCheck: false, lastResend: null },
  { id: "mail-2", kind: "owner_confirmed", message: null, sourceId: "stay-4", bookingId: "stay-4", guestName: guest("Kim Rowe"), checkIn: addDaysIso(today, 9), recipient: "owner@example.com", issue: "The email did not go out.", attempts: 4, endedAt: at(-1, "18:00"), canResend: true, needsProviderCheck: false, lastResend: null },
];
const stuck = [{ id: "stuck-1", message: "changed", state: "due", reason: null, at: at(0, "08:00"), createdAt: 0, locale: "en", contactAt: null, contacted: null, last: null, tries: [] as object[], person: "stuck-1", bookingId: "stay-5", guestName: guest("Ari Lane"), phone: "+66810000004", email: null }];
if (params.has("news")) contacts.push({ ...contacts[2]!, id: "failed-4", person: "failed-4", message: "booked", reason: "off", guestName: guest("Mika Dale"), tries: [] });
const state = { stuck: only ? [] : [...stuck], held: [...held], contacts: only ? [] : [...contacts], unsure: [...unsure], emails: only ? [] : [...emails], tests: [] as unknown[], whatsappTests: [] as unknown[] };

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
    on: server.on, paused: server.paused !== null, messagesOff: false, lineEnded: params.has("ended") ? "contact_changed" : null,
    emails: [{ kind: "stay_confirmed", state: "sent", at: at(-6, "10:00") }],
    messages: server.on ? [
      job("s1", "trip", -1, "09:00", turnedOn ? { tries: [sent("whatsapp", -1, "09:00", "failed"), sent("email", -1, "09:00")].map((item) => item.state === "failed" ? { ...item, code: "not_on_app" } : item) } : {}),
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

/* The team, for the staff messages: one with LINE, one with email only, one nobody can reach. */
const person = (ref: string, name: string, patch: object = {}) => ({ ref, refs: [ref], name: guest(name), owner: ref.endsWith(":owner"), therapist: false, team: true, line: false, email: true, ...patch });
const PEOPLE = [
  person("staffGrant:desk", "Ben Sample", { line: true }),
  person("staff:dao", "Dao Sample", { therapist: true, team: false, email: false }),
  person("staff:mali", "Mali Sample", { therapist: true, line: true }),
  person("staffGrant:owner", "Owner Sample"),
];
const notArrived = () => params.get("staff") !== "failed" ? [] : [
  { id: "staff-1", message: "newb", name: guest("Ben Sample"), at: at(0, "09:10"), state: "failed", tries: [{ app: "line", code: "quota" }, { app: "email", code: "refused" }] },
  { id: "staff-2", message: "tomorrow", name: guest("Dao Sample"), at: at(-1, "18:00"), state: "failed", tries: [{ app: "line", code: "not_linked" }] },
  { id: "staff-3", message: "help", name: null, at: at(-2, "22:40"), state: "unsure", tries: [{ app: "email", code: "no_answer" }] },
];

const PREVIEW: Record<string, string> = { en: "See you soon", de: "Bis bald", th: "แล้วพบกัน", ja: "まもなくお会いします", "zh-CN": "期待与您相见" };
const preview = ({ message, locale }: { message: string; locale: keyof typeof MESSAGE_LANGUAGE_NAMES }) => {
  const isAppointment = (APPOINTMENT_MESSAGES as readonly string[]).includes(message);
  const id = `${isAppointment ? "appointment" : "stay"}_${message}`;
  const whatsapp = isTextLanguage(locale) && id in TEXTS ? readAs(id as TextId, locale, { name: "Sample Guest" }) : null;
  const line = [`${PREVIEW[locale] ?? PREVIEW.en} · Sample Villa`, "Sample Villa · Fri 8 Jan – Wed 13 Jan", "Check-in: from 14:00", "https://resort.example/trip/sample?openExternalBrowser=1"].join("\n");
  return {
    subject: `${PREVIEW[locale] ?? PREVIEW.en} · Sample Villa`,
    title: "Sample",
    blocks: [
      { type: "text", text: "Hi Sample Guest," },
      { type: "text", text: isAppointment ? "Your massage is on Sat 9 Jan at 14:00." : `Your stay at Sample Villa starts on Fri 8 Jan. (${MESSAGE_LANGUAGE_NAMES[locale]})` },
      { type: "rows", rows: [["Check-in", "from 14:00"], ["Address", "1 Sample Road"]] },
      { type: "button", label: "My trip" },
      { type: "text", text: "Questions? Reply to this email.", muted: true },
    ],
    whatsapp,
    line,
    // Only a message about a stay has a villa to show.
    lineCard: isAppointment || params.has("nophoto") ? null : {
      photo: "/pool-villa-pool.webp", title: `${PREVIEW[locale] ?? PREVIEW.en} · Sample Villa`,
      facts: [{ text: "Fri 8 Jan – Wed 13 Jan", large: true }, { text: "Check-in: from 14:00" }], buttons: ["Open My trip", "Open the arrival card"],
    },
  };
};

registerFixtureFunctions({
  queries: {
    "settings/settings:get": () => site,
    "settings/settings:setupChecklist": () => undefined,
    "notifications/settings:get": () => loading ? undefined : {
      on: server.on, since: server.since, paused: server.paused, revision: server.revision, updatedAt: null, updatedBy: null, config: config(), desk: params.get("desk") !== "no",
      apps: APPS.map((id) => {
        const code = id === "email" ? noEmail() ? "not_set_up" : null : id === "line" && lineSetUp ? null : id === "whatsapp" ? whatsappCode() : "not_set_up";
        return { id, ready: code === null, code, keys: id === "email" && code && role === "owner" ? ["RESEND_API_KEY", "EMAIL_FROM"] : [], tells: id !== "email" };
      }), returnsUnnoticed: noEmail() && role === "owner",
    },
    "notifications/lineGuest:state": () => {
      const missing = !lineSetUp ? "account" : lineStage === "noid" ? "line_id" : null;
      return { ready: missing === null, missing, allowed: server.on && config().allowed.line };
    },
    "notifications/whatsapp:overview": () => params.get("meta") === "loading" ? undefined : overview(),
    "notifications/admin:upcoming": upcoming,
    "notifications/admin:preview": preview,
    "notifications/admin:problems": () => ({
      failed: state.contacts, unsure: state.unsure, stuck: state.stuck, held: server.on ? state.held : [], more: { failed: false, unsure: false, stuck: false, held: false }, paused: server.paused !== null,
    }),
    "notifications/admin:forSubject": forSubject,
    "bookings/guestEmailDelivery:failed": () => state.emails,
    "notifications/staff:choices": () => PEOPLE,
    "notifications/staff:failed": notArrived,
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
      state.unsure = state.unsure.filter((row) => row.id !== id);
      state.stuck = state.stuck.filter((row) => row.id !== id);
    },
    "notifications/whatsapp:askApproval": () => {
      if (whatsapp.askedAt !== null && whatsapp.readCode === null && Date.now() - whatsapp.askedAt < 5 * 60_000) throw refused("The texts are on their way to Meta. Try again in 5 minutes.");
      Object.assign(whatsapp, { askedAt: Date.now(), readCode: null, states: whatsapp.states.map((text) => text.code?.startsWith("meta_") ? { state: "not_sent", code: null } : text) });
      window.setTimeout(() => { whatsapp.readAt = Date.now(); askMeta(); notifyFixtureStore(); }, 400);
    },
    "notifications/whatsapp:readAgain": () => {
      if (params.get("meta") === "silent") return;
      window.setTimeout(() => {
        Object.assign(whatsapp, { readAt: Date.now(), readCode: null, checks: whatsapp.checks + 1, states: whatsapp.states.map((text) => text.state === "waiting" ? { state: "approved", code: null } : text) });
        notifyFixtureStore();
      }, 400);
    },
    "bookings/guestEmailDelivery:resend": ({ id }: { id: string }) => { state.emails = state.emails.filter((row) => row.id !== id); },
    "settings/settings:update": ({ bookingRules, email }: { bookingRules?: object; email?: object }) => {
      site = { ...site, revision: site.revision + 1, bookingRules: { ...site.bookingRules, ...bookingRules }, email: { ...site.email, ...email } };
    },
  },
  actions: {
    "notifications/lineGuest:quota": async () => ({ state: "limited", left: lineLeft, limit: 300 }),
    "notifications/admin:sendTest": async (args: unknown) => { state.tests.push(args); return { ok: true, code: null }; },
    "notifications/whatsapp:sendTest": async (args: { phone: string }) => {
      const digits = args.phone.replace(/\D/g, "");
      if (digits.length < 9) return { ok: false, code: "bad_number" };
      if (digits.endsWith("99")) return { ok: false, code: "not_on_app" };
      state.whatsappTests.push(args);
      return { ok: true, code: null };
    },
  },
});

Object.assign(window, {
  fixture: {
    setUpEmail() { emailSetUp = true; notifyFixtureStore(); },
    otherScreen() { server.config = { ...config(), gapHours: 4 }; server.revision += 1; notifyFixtureStore(); },
    server() { return { ...server, config: config(), bookingRules: site.bookingRules, tests: state.tests, whatsappTests: state.whatsappTests, askedAt: whatsapp.askedAt }; },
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
