import { MESSAGE_LANGUAGE_NAMES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import {
  APPOINTMENT_MESSAGES,
  MESSAGE_KINDS,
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

/** Convex variables an app still needs, as the owner knows them. The server names them to the owner only. */
const KEY_WORDS: Record<string, string> = { RESEND_API_KEY: "the email key (RESEND_API_KEY)", EMAIL_FROM: "the sender address (EMAIL_FROM)" };
export const missingWords = (app: App, keys: readonly string[]) => `${APP_NAMES[app]} is missing ${keys.map((key) => `${KEY_WORDS[key] ?? key} in Convex`).join(" and ")}.`;

/** The tabs of the message list. Staff messages join as one line: `{ id: "staff", label: "Staff", messages: STAFF_MESSAGES }`. */
export const MESSAGE_GROUPS: readonly { id: string; label: string; messages: readonly MessageId[] }[] = [
  { id: "stays", label: "Stays", messages: STAY_MESSAGES },
  { id: "appointments", label: "Appointments", messages: APPOINTMENT_MESSAGES },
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
  moved: "Right away, when it changes",
  dropped: "Right away, when it is cancelled",
};

export const whenWords = (id: MessageId, setting: MessageSetting) =>
  setting.times?.length ? setting.times.map((time) => timeWords(id, time)).join(" and ") : RIGHT_AWAY[id] ?? "Right away";

export const planOf = (config: NotificationConfig, id: MessageId): Plan<App> => config.messages[id].plan ?? config.usual[MESSAGE_KINDS[id].audience];

export type Ready = Record<App, boolean>;

/** The apps this plan can really use: set up, allowed, and chosen for it. */
export function usedApps(plan: Plan<App>, allowed: NotificationConfig["allowed"], ready: Ready) {
  const open = plan.order.filter((app) => allowed[app] && ready[app]);
  return { every: open.filter((app) => plan.use[app] === "every"), turn: open.filter((app) => plan.use[app] === "turn") };
}

const later = (minutes: number) => minutes % 60 === 0 && minutes >= 60 ? plural(minutes / 60, "hour") : plural(minutes, "minute");

/**
 * What happens, in a sentence or two: "WhatsApp first. If it does not arrive in 30 minutes, email." `tells`: the apps
 * that report arrival. On the others, only a message that can't be sent moves on.
 */
export function resultWords(plan: Plan<App>, config: Pick<NotificationConfig, "allowed" | "waitMinutes" | "ownFirst">, ready: Ready, tells: Ready) {
  const { every, turn } = usedApps(plan, config.allowed, ready);
  if (!every.length && !turn.length) return "No app can be used, so this does not go out.";
  const parts: string[] = [];
  if (every.length) parts.push(`${every.map((app) => APP_NAMES[app]).join(" and ")} every time.`);
  const [first, ...rest] = turn;
  if (first) {
    if (!rest.length) parts.push(every.length ? `Also ${APP_NAMES[first]}.` : `${APP_NAMES[first]} only.`);
    else {
      const next = rest.map((app) => APP_NAMES[app]).join(", then ");
      const condition = !tells[first] ? "If it can't be sent" : config.waitMinutes ? `If it does not arrive in ${later(config.waitMinutes)}` : "If sending fails";
      parts.push(`${every.length ? "Also " : ""}${APP_NAMES[first]} first. ${condition}, ${next}.`);
      // Only an app a booking can come from: not email.
      const from = turn.filter((app) => app !== "email");
      if (config.ownFirst && from.length) parts.push(`A guest who booked from ${from.map((app) => APP_NAMES[app]).join(" or ")} gets it there first.`);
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
  already_sent: "today's email already said it",
  already_left: "the guest had left",
  already_here: "the guest had arrived",
  messages_off: "messages are off for this booking",
  no_contact: "there is no phone or email",
  never_told: "it was cancelled before the guest heard",
  together: "it is in one message with another appointment",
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
  unreached: "nobody could be reached, so call them",
  no_app_ready: "no app that is allowed is set up",
  recipient_changed: "the email address changed",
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

const TRY_WORDS = { sending: "sending", sent: "sent", delivered: "arrived", read: "read", failed: "did not arrive", unsure: "not sure it arrived", skipped: "not used" } as const;
export type TryView = { app: App; at: number; state: keyof typeof TRY_WORDS; code: string | null };
/** "Email sent 27 Dec, 09:00", "WhatsApp not used: that app is not set up". */
export const tryWords = ({ app, at, state, code }: TryView) =>
  state === "skipped" ? `${APP_NAMES[app]} not used: ${reasonWords(code)}` : `${APP_NAMES[app]} ${TRY_WORDS[state]} ${staffDateTime(at)}`;
