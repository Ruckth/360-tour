import { MESSAGE_LANGUAGE_NAMES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import {
  APPOINTMENT_MESSAGES,
  APPS,
  configFrom,
  MESSAGE_KINDS,
  STAY_MESSAGES,
  type App,
  type MessageId,
  type MessageSetting,
  type NotificationConfig,
} from "convex/shared/notifications/types";
import type { MessageTime, Plan } from "convex/shared/notifications/rules";
import { staffDateTime } from "@/shared/format/dates";

/* Plain words for the notification screens. Pure, so the settings screen and the booking sheets say the same. */

export const APP_NAMES: Record<App, string> = { whatsapp: "WhatsApp", email: "Email", line: "LINE" };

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

export function timeWords(id: MessageId, time: MessageTime) {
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

export const appsWords = (every: App[], turn: App[]) =>
  [every.map((app) => APP_NAMES[app]).join(" and ") + (every.length ? " every time" : ""), turn.map((app) => APP_NAMES[app]).join(", then ")].filter(Boolean).join("; ") || "No app";

const later = (minutes: number) => minutes % 60 === 0 && minutes >= 60 ? plural(minutes / 60, "hour") : plural(minutes, "minute");

/** What happens, in one or two sentences: "WhatsApp first. If it does not arrive in 30 minutes, email." */
export function resultWords(plan: Plan<App>, config: Pick<NotificationConfig, "allowed" | "waitMinutes">, ready: Ready) {
  const { every, turn } = usedApps(plan, config.allowed, ready);
  if (!every.length && !turn.length) return "No app can be used, so this does not go out.";
  const parts: string[] = [];
  if (every.length) parts.push(`${every.map((app) => APP_NAMES[app]).join(" and ")} every time.`);
  const [first, ...rest] = turn;
  if (first) {
    if (!rest.length) parts.push(every.length ? `Also ${APP_NAMES[first]}.` : `${APP_NAMES[first]} only.`);
    else {
      const next = rest.map((app) => APP_NAMES[app]).join(", then ");
      parts.push(`${every.length ? "Also " : ""}${APP_NAMES[first]} first. ${config.waitMinutes ? `If it does not arrive in ${later(config.waitMinutes)}` : "If sending fails"}, ${next}.`);
    }
  }
  return parts.join(" ");
}

export const sameTime = (a: MessageTime, b: MessageTime) => a.n === b.n && a.unit === b.unit && a.at === b.at;

/** Two equal times would send the same message twice, and the server refuses them. */
export const hasSameTimes = (times: readonly MessageTime[] = []) => times.some((time, i) => times.findIndex((other) => sameTime(other, time)) !== i);

/**
 * What is saved: a message the owner never changed is left out, so it keeps following the resort's own settings
 * until then (the days of the arrival and review emails).
 */
export function savable(config: NotificationConfig, days: { preArrivalDaysBefore: number; reviewDaysAfter: number }) {
  const defaults = configFrom(undefined, days).messages, stable = (value: unknown) => JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
  return { ...config, messages: Object.fromEntries(Object.entries(config.messages).filter(([id, setting]) => stable(setting) !== stable(defaults[id as MessageId]))) };
}

export const emptyUse = (): Plan<App> => ({ order: [...APPS], use: { whatsapp: "never", email: "never", line: "never" } });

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
};
export const reasonWords = (code: string | null | undefined) => code ? REASONS[code] ?? "it did not go out" : "";

const TRY_WORDS = { sending: "sending", sent: "sent", delivered: "arrived", read: "read", failed: "did not arrive", unsure: "not sure it arrived", skipped: "not used" } as const;
export type TryView = { app: App; at: number; state: keyof typeof TRY_WORDS; code: string | null };
/** "Email sent 27 Dec, 09:00", "WhatsApp not used: that app is not set up". */
export const tryWords = ({ app, at, state, code }: TryView) =>
  state === "skipped" ? `${APP_NAMES[app]} not used: ${reasonWords(code)}` : `${APP_NAMES[app]} ${TRY_WORDS[state]} ${staffDateTime(at)}`;
