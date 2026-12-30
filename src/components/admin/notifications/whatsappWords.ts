import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { MESSAGE_LANGUAGE_NAMES } from "convex/shared/guestProfileOptions";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import type { MessageId, NotificationConfig } from "convex/shared/notifications/types";
import { count } from "./words";

/* Plain words for the WhatsApp card: what is set up, where each text stands at Meta, and why something failed. Pure. */

export type WhatsappSetup = FunctionReturnType<typeof api.notifications.whatsapp.overview>;
export type WhatsappText = WhatsappSetup["texts"][number];
type TextState = WhatsappText["state"];

const NAMES: Record<WhatsappText["id"], [MessageId, string?]> = {
  stay_confirmed: ["confirmed"],
  stay_confirmed_link: ["confirmed", "with the trip page"],
  stay_changed: ["changed"],
  stay_changed_link: ["changed", "with the trip page"],
  stay_cancelled: ["cancelled"],
  stay_pay: ["pay"],
  stay_trip: ["trip"],
  stay_trip_ride: ["trip", "asks for the flight of a booked ride"],
  stay_trip_pickup: ["trip", "offers the pick-up that comes with the stay"],
  stay_before: ["before"],
  stay_before_ride: ["before", "asks for the flight of a booked ride"],
  stay_before_pickup: ["before", "offers the pick-up that comes with the stay"],
  stay_arrive: ["arrive"],
  stay_leave: ["leave"],
  stay_leave_late: ["leave", "with a late check-out"],
  stay_after: ["after"],
  appointment_booked: ["booked"],
  appointment_booked_ride: ["booked", "for a ride"],
  appointment_booked_flight: ["booked", "for a ride, asks for the flight"],
  appointment_remind: ["remind"],
  appointment_remind_ride: ["remind", "for a ride"],
  appointment_remind_flight: ["remind", "for a ride, asks for the flight"],
  appointment_moved: ["moved"],
  appointment_moved_flight: ["moved", "for a ride, asks for the flight"],
  appointment_dropped: ["dropped"],
  appointment_thanks: ["thanks"],
};
/** "Booking confirmed, with the trip page". */
export const textTitle = (id: WhatsappText["id"]) => { const [message, variant] = NAMES[id]; return variant ? `${MESSAGE_NAMES[message]}, ${variant}` : MESSAGE_NAMES[message]; };

const TEXT_STATES: Record<TextState, string> = {
  refused: "Refused",
  changed: "Different at Meta",
  no_site: "Can't be sent to Meta",
  not_sent: "Not sent to Meta",
  waiting: "Waiting for Meta",
  approved: "Approved",
};
/** What needs a look first. */
const ORDER = Object.keys(TEXT_STATES) as TextState[];
export const needsLook = (state: TextState) => state === "refused" || state === "changed" || state === "no_site";

/** "1 refused · 40 approved", what needs a look first. */
export const countWords = (texts: readonly WhatsappText[]) =>
  ORDER.map((state) => [state, texts.filter((text) => text.state === state).length] as const).filter(([, found]) => found)
    .map(([state, found]) => `${found} ${TEXT_STATES[state].toLowerCase().replace("meta", "Meta")}`).join(" · ");

/** One text in all its languages: "Approved", or "Refused: Deutsch · Approved: English, Français". */
export function languageWords(texts: readonly WhatsappText[]) {
  const groups = ORDER.map((state) => ({ state, names: texts.filter((text) => text.state === state).map((text) => MESSAGE_LANGUAGE_NAMES[text.language]) })).filter(({ names }) => names.length);
  return groups.map(({ state, names }) => ({ state, words: groups.length === 1 ? TEXT_STATES[state] : `${TEXT_STATES[state]}: ${names.join(", ")}` }));
}

export type TextGroup = { id: WhatsappText["id"]; texts: WhatsappText[] };
/** The texts by message, those that need a look first. */
export function textGroups(texts: readonly WhatsappText[]): TextGroup[] {
  const groups = new Map<WhatsappText["id"], WhatsappText[]>();
  for (const text of texts) groups.set(text.id, [...groups.get(text.id) ?? [], text]);
  const rank = ({ texts: own }: TextGroup) => Math.min(...own.map((text) => needsLook(text.state) ? 0 : 1));
  return [...groups].map(([id, own]) => ({ id, texts: own })).sort((a, b) => rank(a) - rank(b));
}

const REFUSED: Record<string, string> = {
  abusive_content: "Meta finds the words offensive.",
  invalid_format: "Meta says the text has a wrong format.",
  promotional: "Meta takes it for advertising.",
  scam: "Meta takes it for a scam.",
  tag_content_mismatch: "Meta says the language or the kind of text is wrong.",
  incorrect_category: "Meta counts it as advertising, not as a booking message.",
  paused: "Meta paused it, because guests reacted badly to it.",
  disabled: "Meta switched it off, because guests reacted badly to it.",
  limit_exceeded: "The WhatsApp account has too many texts.",
  archived: "It was put away at Meta.",
  deleted: "It was deleted at Meta.",
  pending_deletion: "It is being deleted at Meta.",
};
/** Why a text can't be used, with Meta's own code to look up. Empty when nothing is wrong. */
export function whyWords({ state, code }: Pick<WhatsappText, "state" | "code">): string {
  if (state === "changed") return "The words at Meta are not the ones shown here.";
  if (state === "no_site") return "It opens a page of your website, and the server doesn't know the website's https address yet.";
  if (state !== "refused") return "";
  const number = code?.startsWith("meta_") ? code.slice(5) : null;
  if (number) return `Meta did not take it. Meta's code: ${number}.`;
  return code && code !== "other" ? `${REFUSED[code] ?? "Meta did not accept it."} Meta's code: ${code.toUpperCase()}.` : "Meta did not accept it and gave no reason.";
}

/** Why Meta could not be asked. */
const META: Record<string, string> = {
  no_answer: "Meta did not answer.",
  no_access: "Meta refused our key. It may have run out, or it may not be allowed to manage texts.",
  busy: "Meta was too busy.",
  account_problem: "The WhatsApp account has a problem at Meta, for example with its payment method.",
};
export const metaWords = (code: string) => META[code] ?? "Meta refused the request.";

const TEST: Record<string, string> = {
  bad_number: "That is not a full phone number. Numbers outside Thailand need the country code.",
  guest_stopped: "This number asked us to stop, so nothing was sent.",
  not_on_app: "This number can't be reached on WhatsApp.",
  no_text: "Meta has not approved this text, so nothing was sent.",
  text_refused: "Meta did not take this text. Check with Meta again.",
  texts_not_read: "Not sent, because we could not check our texts with Meta for 2 days. Check with Meta first.",
  held_back: "WhatsApp held it back: this number got too many messages lately, or its country is not allowed.",
  no_answer: "Meta did not answer, so it may still arrive. Check the phone before you try again.",
};
export const testWords = (code: string | null) => code === null ? "Sent to WhatsApp. Check the phone." : TEST[code] ?? `Not sent. ${metaWords(code)}`;

const HELPER = "The person who looks after your website";
const SETUP: Record<string, [string, string]> = {
  not_set_up: ["Not connected yet.", `${HELPER} adds the WhatsApp key and phone number on the server.`],
  bad_keys: ["Not connected yet.", `${HELPER} corrects the WhatsApp keys on the server: they don't fit together.`],
  no_business_account: ["Almost connected.", `${HELPER} adds the number of the WhatsApp business account on the server.`],
  no_webhook: ["Almost connected.", `${HELPER} finishes this on the server: WhatsApp can't reach us yet, so a guest's STOP would not arrive.`],
  texts_not_sent: ["Connected.", "Meta has to approve our texts before a guest can get one."],
  texts_not_known: ["Not ready.", "Meta has not told us yet where the texts stand. Until then the next app is used."],
  texts_not_read: ["Not used for now.", "We could not check our texts with Meta for 2 days, so the next app is used."],
};
const READ: Record<WhatsappText["language"], string> = { en: "English", de: "German", fr: "French", th: "Thai" };
const either = (words: string[]) => words.length > 1 ? `${words.slice(0, -1).join(", ")} or ${words.at(-1)}` : words.join("");

type Standing = { code: string | null; on: boolean; paused: boolean; allowed: boolean; language: NotificationConfig["language"]; /** Null for someone who may not see them. */ texts: readonly WhatsappText[] | null };
/** Where WhatsApp stands, and what comes next. */
export function setupWords({ code, on, paused, allowed, language, texts }: Standing): { title: string; next: string } {
  if (code === "texts_not_approved") return texts && !texts.some((text) => text.state === "waiting")
    ? { title: "No text is approved.", next: "The next app is used instead. Open the texts to see why." }
    : { title: "Waiting for Meta.", next: "Meta checks the texts, up to 24 hours. Until then the next app is used." };
  if (code !== null) { const [title, next] = SETUP[code] ?? SETUP.not_set_up; return { title, next }; }
  if (!allowed) return { title: "Ready, but not turned on.", next: "Turn it on in General rules, under Apps we may use." };
  if (!on) return { title: "Ready.", next: "It starts when you press Start sending." };
  const title = paused ? "On, but paused." : "On.";
  if (!texts) return { title, next: "" };
  // Only what a guest can really get: a language without an approved text goes on the next app.
  const used = texts.filter((text) => language === "guest" || text.language === "en"), approved = used.filter((text) => text.state === "approved");
  if (!approved.length) return { title: "No text can be used.", next: "The next app is used instead. Open the texts to see why." };
  const languages = (Object.keys(READ) as WhatsappText["language"][]).filter((id) => approved.some((text) => text.language === id)).map((id) => READ[id]);
  const who = language === "guest" ? `For guests who said yes to it and read ${either(languages)}.` : "For guests who said yes to it, always in English.";
  return { title, next: `${who} ${approved.length === used.length ? "For everyone else" : "Some texts are still missing. For those, and for everyone else,"} the next app is used.` };
}

/** The question before anything goes to Meta. */
export const askQuestion = (texts: number) => ({
  title: `Send ${count(texts, "text")} to Meta?`,
  description: "Meta checks them, up to 24 hours. Nothing goes to a guest. Let someone who speaks German, French and Thai read those texts first: changing one later means a new check.",
  confirmLabel: `Send ${count(texts, "text")}`,
  cancelLabel: "Not now",
});
