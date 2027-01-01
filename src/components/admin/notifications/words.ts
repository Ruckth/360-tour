import { MESSAGE_LANGUAGE_NAMES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import {
  APPOINTMENT_MESSAGES,
  MESSAGE_KINDS,
  STAFF_MESSAGES,
  STAY_MESSAGES,
  type App,
  type MessageId,
  type MessageSetting,
  type NotificationConfig,
} from "convex/shared/notifications/types";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import type { MessageTime, Plan } from "convex/shared/notifications/rules";
import { staffDateTime } from "@/shared/format/dates";

/* Plain words for the notification screens. Pure, so the settings screen and the booking sheets say the same. */

export const APP_NAMES: Record<App, string> = { whatsapp: "WhatsApp", email: "Email", line: "LINE" };

/** What an app still needs, as the owner knows it. The server names its settings to the owner only; those stay under Technical details. */
const KEY_WORDS: Record<string, string> = { RESEND_API_KEY: "the email key", EMAIL_FROM: "the sender address" };
export const missingWords = (app: App, keys: readonly string[]) =>
  `${APP_NAMES[app]} is missing ${[...new Set(keys.map((key) => KEY_WORDS[key] ?? "a setting on the website"))].join(" and ")}.`;

/** The tabs of the message list. Staff is for whoever manages the team. */
export const MESSAGE_GROUPS: readonly { id: string; label: string; messages: readonly MessageId[] }[] = [
  { id: "stays", label: "Stays", messages: STAY_MESSAGES },
  { id: "appointments", label: "Appointments", messages: APPOINTMENT_MESSAGES },
  { id: "staff", label: "Staff", messages: STAFF_MESSAGES },
];

export const LANGUAGES = Object.entries(MESSAGE_LANGUAGE_NAMES) as [MessageLanguage, string][];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const count = plural;

/** Messages that have a time of their own; the rest go as soon as something happens. */
export const isTimed = (id: MessageId) => MESSAGE_KINDS[id].kind === "before" || MESSAGE_KINDS[id].kind === "after" || id === "tomorrow";

const isAppointment = (id: MessageId) => (APPOINTMENT_MESSAGES as readonly string[]).includes(id);

/** What a set time counts from: "before arrival", "after the visit". */
export function anchorWords(id: MessageId) {
  const { kind, anchor } = MESSAGE_KINDS[id];
  if (isAppointment(id)) return kind === "after" ? "after the visit" : "before it starts";
  return kind === "after" ? "after check-out" : anchor === "end" ? "before check-out" : "before arrival";
}

function timeWords(id: MessageId, time: MessageTime) {
  if (Number.isNaN(time.n)) return `Set how long ${anchorWords(id)}`;
  if (time.unit === "hour") return `${plural(time.n, "hour")} ${anchorWords(id)}`;
  if (time.n === 0) return `${isAppointment(id) ? "Same day" : "Arrival day"} at ${time.at}`;
  return `${plural(time.n, "day")} ${anchorWords(id)}, ${time.at}`;
}

const RIGHT_AWAY: Partial<Record<MessageId, string>> = {
  changed: "Right away, when it changes",
  cancelled: "Right away, when it is cancelled",
  receipt: "Right away, on a payment or a refund",
  moved: "Right away, when it changes",
  dropped: "Right away, when it is cancelled",
  monthend: "The next morning, at 09:00",
};

export const whenWords = (id: MessageId, setting: MessageSetting) =>
  id === "tomorrow" ? `The day before, at ${setting.times?.[0]?.at}` : setting.times?.length ? setting.times.map((time) => timeWords(id, time)).join(" and ") : RIGHT_AWAY[id] ?? "Right away";

export const planOf = (config: NotificationConfig, id: MessageId): Plan<App> => config.messages[id].plan ?? config.usual[MESSAGE_KINDS[id].audience];

export type Ready = Record<App, boolean>;
/** Why an app can't be used now, by the server's code: nobody set it up, or Meta still has to say something about its texts. */
export const notReadyWords = (code: string | null | undefined) => code?.startsWith("texts_") && code !== "texts_not_sent" ? "Not ready now" : "Not set up yet";

/** The apps this plan can really use: set up, allowed, and chosen for it. */
export function usedApps(plan: Plan<App>, allowed: NotificationConfig["allowed"], ready: Ready) {
  const open = plan.order.filter((app) => allowed[app] && ready[app]);
  return { every: open.filter((app) => plan.use[app] === "every"), turn: open.filter((app) => plan.use[app] === "turn") };
}

const later = (minutes: number) => minutes % 60 === 0 && minutes >= 60 ? plural(minutes / 60, "hour") : plural(minutes, "minute");

/**
 * What happens, in a sentence or two: "WhatsApp (if the guest said yes) first. If it does not arrive in 30 minutes, Email." `tells`: the apps
 * that report arrival. On the others, only a message that can't be sent moves on.
 */
export function resultWords(plan: Plan<App>, config: Pick<NotificationConfig, "allowed" | "waitMinutes" | "ownFirst">, ready: Ready, tells: Ready) {
  const { every, turn } = usedApps(plan, config.allowed, ready);
  if (!every.length && !turn.length) return "No app can be used, so this does not go out.";
  const parts: string[] = [];
  const named = (app: App) => app === "whatsapp" ? "WhatsApp (if the guest said yes)" : APP_NAMES[app];
  if (every.length) parts.push(`${every.map(named).join(" and ")} every time.`);
  const [first, ...rest] = turn;
  if (first) {
    if (!rest.length) parts.push(every.length ? `Also ${named(first)}.` : `${named(first)} only.`);
    else {
      const next = rest.map(named).join(", then ");
      const condition = !tells[first] ? "If it can't be sent" : config.waitMinutes ? `If it does not arrive in ${later(config.waitMinutes)}` : "If sending fails";
      parts.push(`${every.length ? "Also " : ""}${named(first)} first. ${condition}, ${next}.`);
      // Only an app a booking can come from: not email.
      const from = turn.filter((app) => app !== "email");
      // A LINE linked to the booking counts as their own app too.
      const linked = from.includes("line") ? ", or linked LINE to their booking," : "";
      if (config.ownFirst && from.length) parts.push(`A guest who booked from ${from.map((app) => APP_NAMES[app]).join(" or ")}${linked} gets it there first.`);
    }
  }
  return parts.join(" ");
}

/** Minutes before arrival day starts that a time set in days goes; a time in hours counts from the arrival itself. */
const before = (time: MessageTime) => time.unit === "hour" ? time.n * 60 : time.n * 1440 - Number(time.at?.slice(0, 2)) * 60 - Number(time.at?.slice(3));

/**
 * Says so when another reminder about the arrival (or this one twice) is set to the same moment, or closer than the
 * wait between two messages: only one of them goes then.
 */
export function crowdedWords(config: NotificationConfig, id: MessageId): string {
  const reminds = (other: MessageId) => MESSAGE_KINDS[other].kind === "before" && MESSAGE_KINDS[other].anchor !== "end";
  const own = config.messages[id];
  if (!own.on || !reminds(id)) return "";
  const gap = config.gapHours * 60;
  for (const [index, time] of (own.times ?? []).entries()) {
    for (const other of isAppointment(id) ? [id] : STAY_MESSAGES.filter(reminds)) {
      const setting = config.messages[other];
      if (!setting.on) continue;
      for (const [at, against] of (setting.times ?? []).entries()) {
        // Days and hours count from different moments, so they are not compared.
        if ((other === id && at === index) || time.unit !== against.unit) continue;
        const apart = Math.abs(before(time) - before(against));
        if (apart >= gap) continue;
        return other === id ? `Two of these times are less than ${plural(config.gapHours, "hour")} apart, so only the later one goes.`
          : `${apart ? `Less than ${plural(config.gapHours, "hour")} from` : "At the same time as"} “${MESSAGE_NAMES[other]}”, so only one of the two goes.`;
      }
    }
  }
  return "";
}

export const sameTime = (a: MessageTime, b: MessageTime) => a.n === b.n && a.unit === b.unit && a.at === b.at;

/** Two equal times would send the same message twice, and the server refuses them. */
export const hasSameTimes = (times: readonly MessageTime[] = []) => times.some((time, i) => times.findIndex((other) => sameTime(other, time)) !== i);

/* ------------------------------------------------------------------------------------------------ */
/* What went out, or did not. */

const REASONS: Record<string, string> = {
  off: "this message is switched off",
  stopped: "sending was stopped",
  too_late: "it was too late to be of use",
  gone: "the booking is gone",
  erased: "the guest asked to be erased",
  moved: "the dates changed",
  replaced: "a newer message said it",
  reopened: "the booking was opened again",
  cancelled: "the booking was cancelled",
  not_confirmed: "the booking is not confirmed",
  over: "it was already over",
  nothing_to_say: "there was nothing to say",
  already_sent: "an earlier email already said it",
  already_left: "the guest had left",
  already_here: "the guest had arrived",
  never_came: "nobody checked the guest in",
  messages_off: "messages are off for this booking",
  no_contact: "there is no phone or email",
  never_told: "it was cancelled before the guest heard",
  together: "it is in one message with another booking",
  staff: "staff skipped it",
  reminded: "already reminded earlier",
  unchanged: "nothing changed for the guest",
  paused: "sending was paused",
  other_goes: "a later reminder goes instead",
  after_its_time: "its time had passed",
  too_close: "it was booked too close to the time",
  before_start: "it was due before sending started",
  booked_late: "booked late",
  day_in_both: "moved into daytime",
  before_night: "moved to before the night",
  after_night: "moved to the morning",
  no_address: "there is no address for it",
  not_set_up: "that app is not set up",
  no_time: "there was no time left",
  no_answer: "no answer came back",
  refused: "the provider refused it",
  returned: "it came back",
  not_delivered: "the mail service could not deliver it",
  address_dead: "emails to this address come back",
  no_phone: "there is no phone number it can go to",
  no_yes: "the guest has not said yes to WhatsApp",
  guest_stopped: "the guest asked us to stop",
  no_text: "there is no approved text in the guest's language",
  value_missing: "a detail the text needs is missing",
  too_long: "it is too long for the app",
  not_on_app: "the number can't be reached there",
  text_refused: "the text was not accepted",
  no_access: "our key was refused",
  account_problem: "our account has a problem",
  busy: "the app was too busy",
  held_back: "the app held it back",
  not_allowed: "the app did not allow it",
  not_started: "it was never handed over",
  bad_keys: "that app is not set up",
  no_business_account: "that app is not set up",
  no_webhook: "that app is not set up",
  texts_not_sent: "that app is not ready",
  texts_not_known: "that app is not ready",
  texts_not_read: "that app is not ready",
  texts_not_approved: "that app is not ready",
  not_linked: "no LINE is linked",
  quota_low: "few free LINE messages were left",
  quota: "no free LINE messages were left",
  guest_changed: "their contact changed",
  email_only: "only the email can say this",
  already_told: "the shared staff chat was told",
  person_gone: "they no longer work here",
  answered: "somebody had already answered it",
  not_chosen: "they are no longer chosen for it",
  nothing: "there was nothing to tell",
  nothing_new: "there was nothing new to tell",
  unreached: "nobody could be reached, so call them",
  no_app_ready: "no app that is allowed is set up",
  recipient_changed: "the phone number or email changed",
  rewrite: "what it listed changed while it waited",
  not_configured: "email is not set up",
  no_response: "the email provider did not answer",
  worker_stopped: "sending stopped part way",
  outcome_unknown: "too long has passed to try again safely",
  stay_ineligible: "the booking no longer needs it",
  stay_gone: "the booking is gone",
  link_replaced: "a newer My trip link replaced the one in it",
};
export const reasonWords = (code: string | null | undefined) => code ? REASONS[code] ?? "it did not go out" : "";

/** The same for a staff message, where a guest's words would not fit. */
const STAFF_REASONS: Record<string, string> = { recipient_changed: "their email or LINE chat changed", too_late: "it was too late to be of use", off: "the message is switched off" };
export const staffReasonWords = (code: string) => STAFF_REASONS[code] ?? reasonWords(code);

/** What a message's end means for this guest, where the reason's own words would not say it. */
export function endWords({ message, state, reason }: { message: MessageId; state: string; reason?: string | null }): string {
  if (reason === "unreached") return "Nobody could be reached. Call them.";
  if (message !== "booked") return "";
  // They last heard that it is cancelled, and no message will say otherwise.
  if (reason === "off" && state === "failed") return `The “${MESSAGE_NAMES.booked}” message is switched off, but they last heard it is cancelled. Tell them it is on again.`;
  return reason === "unchanged" && state === "skipped" ? "They knew about it already" : "";
}

/** The same for a message still to come, where the past words would read as if it already happened. */
const COMING: Record<string, string> = {
  nothing_to_say: "nothing to say to this guest",
  after_its_time: "its time has passed",
  too_late: "too late to be of use",
  too_close: "booked too close to the time",
  before_start: "its time is before sending started",
};
export const comingWords = (code: string | null) => `Won't be sent: ${code ? COMING[code] ?? reasonWords(code) : "nothing to say to this guest"}`;

const TRY_WORDS = { sending: "sending", sent: "sent", delivered: "arrived", read: "read", failed: "did not arrive", unsure: "may have arrived", skipped: "not used" } as const;
export type TryView = { app: App; at: number; state: keyof typeof TRY_WORDS; code: string | null };
/** "Email sent 27 Dec, 09:00", "WhatsApp not used: that app is not set up", "WhatsApp did not arrive 27 Dec, 09:00: the number can't be reached there". */
export function tryWords({ app, at, state, code }: TryView) {
  if (state === "skipped") return `${APP_NAMES[app]} not used: ${reasonWords(code)}`;
  // "Refused" alone says no more than "did not arrive".
  const why = state === "failed" && code && code !== "refused" && (app === "line" && code === "recipient_changed" ? "their LINE chat changed" : REASONS[code]);
  return `${APP_NAMES[app]} ${TRY_WORDS[state]} ${staffDateTime(at)}${why ? `: ${why}` : ""}`;
}

/** Which of the staff apps go out for a message now. */
export type StaffApps = { line: boolean; email: boolean };
type Contact = { line: boolean; email: boolean };

export const staffApps = (plan: Plan<App>, allowed: NotificationConfig["allowed"], ready: Ready): StaffApps => {
  const open = (app: "line" | "email") => Boolean(allowed[app] && ready[app] && plan.use[app] !== "never");
  return { line: open("line"), email: open("email") };
};
export const canBeReached = (person: Contact, apps: StaffApps) => (person.line && apps.line) || (person.email && apps.email);

/** The line under a person's name: how a staff message gets to them as things are now. */
export function contactWords(person: Contact, apps: StaffApps) {
  if (person.line && apps.line) return "LINE linked";
  const email = person.email && apps.email;
  if (person.line) return email ? "Email, while LINE is off" : "Can't be reached while LINE is off";
  return email ? "Email only" : "Can't be reached";
}
