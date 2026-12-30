import {
  BOOKING_RULE_RANGES,
  CHAT_REPLY_LIMIT_RANGES,
  MAX_WORDS_RANGE,
  type EffectiveSettings,
  type SettingsInput,
} from "convex/shared/siteSettings";
import type { WhenBedsFull } from "convex/shared/beds";
import type { FirstPlace } from "convex/shared/places";
import { FIRST_PLACE_OPTIONS, massageRuleText, WHEN_BEDS_FULL_OPTIONS } from "./massage-rules";

export type FieldDef = {
  name: string;
  label: string;
  type?: "text" | "email" | "time" | "number" | "url" | "textarea" | "count" | "choice";
  placeholder?: string;
  hint?: string;
  unit?: string;
  wide?: boolean;
  required?: boolean;
  min?: number;
  max?: number;
  /** For a `choice`: every option is shown, with what it does. */
  options?: readonly { value: string; label: string; hint: string }[];
};

export type Section = "business" | "ai" | "email" | "bookingRules";

export type SettingsRecord = EffectiveSettings & {
  revision: number;
  defaultOwnerNotificationEmail?: string | null;
  defaultOwnerNotificationConfigured?: boolean;
};

export const FAST_REPLIES_COST = "OpenAI charges 2× its standard token rates for fast replies. In our tests, the first replies after switching cost up to 5× as the prompt cache warmed up.";

/** When today's two timed emails go. They count until sending guest messages is started, so they show only until then. */
export const TODAYS_EMAIL_FIELDS: FieldDef[] = [
  { name: "preArrivalDaysBefore", label: "Pre-arrival email", type: "number", unit: "days before", hint: "Includes late bookings up to the day before arrival." },
  { name: "reviewDaysAfter", label: "Review request email", type: "number", unit: "days after", hint: "Catches up through 7 days after check-out." },
];

export const SECTIONS: Record<
  Section,
  { title: string; description: string; fields: (s: EffectiveSettings) => FieldDef[]; values: (s: EffectiveSettings) => Record<string, string> }
> = {
  bookingRules: {
    title: "Booking rules",
    description: "Online booking rules across the resort, with stay limits and unpaid expiry applying to guest bookings only.",
    fields: () => [
      { name: "unpaidHoldMinutes", label: "Reservation held while awaiting payment", type: "number", unit: "min", hint: "Minutes the dates stay reserved while the guest pays. Opening the payment page extends this until that page expires." },
      { name: "chatQuoteValidityMinutes", label: "Guest confirmation window for chat quotes", type: "number", unit: "min", hint: "Minutes a guest has to confirm a booking summary sent in chat before the quote expires." },
      { name: "minNights", label: "Minimum stay", type: "number", unit: "nights" },
      { name: "maxAdvanceDays", label: "Book up to", type: "number", unit: "days ahead" },
      { name: "sameDayCutoff", label: "Same-day booking cutoff", type: "time", hint: "Resort time (Asia/Bangkok). Leave blank for no cutoff." },
      { name: "guestBookingsPerHour", label: "Bookings per guest", type: "number", unit: "an hour", hint: "Per phone number, and per email for villas." },
      { name: "siteBookingsPerHour", label: "Bookings across the site", type: "number", unit: "an hour", hint: "All guests together." },
      { name: "beds", label: "Beds", type: "count", hint: "A bed is in use until the turnaround is over. Mark a service that needs none in Services.", max: BOOKING_RULE_RANGES.beds[1], wide: true },
      { name: "whenBedsFull", label: "When beds are full", type: "choice", options: WHEN_BEDS_FULL_OPTIONS, wide: true },
      { name: "firstPlace", label: "First place offered", type: "choice", options: FIRST_PLACE_OPTIONS, wide: true },
    ],
    values: (s) => Object.fromEntries(Object.entries(s.bookingRules).map(([key, value]) => [key, String(value)])),
  },
  business: {
    title: "Business profile",
    description: "Resort profile used by the website, the AI concierge, guest emails and the admin.",
    fields: () => [
      { name: "businessName", label: "Business name", required: true },
      { name: "tagline", label: "Tagline" },
      { name: "contactEmail", label: "Contact email", type: "email" },
      { name: "contactPhone", label: "Contact phone" },
      { name: "whatsapp", label: "WhatsApp number" },
      { name: "lineId", label: "LINE ID", placeholder: "@yourline" },
      { name: "lineUrl", label: "LINE URL", type: "url", placeholder: "https://line.me/R/ti/p/@yourline", wide: true },
      { name: "address", label: "Address", wide: true },
      { name: "mapsUrl", label: "Google Maps link", type: "url", wide: true, placeholder: "https://maps.app.goo.gl/…", hint: "In Google Maps, open your place › Share › Copy link. Guests get directions only with this link." },
      { name: "currency", label: "Currency", placeholder: "THB", required: true },
      { name: "timezone", label: "Time zone", placeholder: "Asia/Bangkok", required: true },
      { name: "checkInTime", label: "Check-in time", type: "time", required: true },
      { name: "checkOutTime", label: "Check-out time", type: "time", required: true },
      {
        name: "cancellationPolicy",
        label: "Cancellation policy",
        type: "textarea",
        hint: "Guests read this on the website and hear it from the AI concierge. Leave blank to not mention a policy.",
        wide: true,
      },
    ],
    values: (s) => ({
      businessName: s.businessName,
      tagline: s.tagline,
      contactEmail: s.contactEmail,
      contactPhone: s.contactPhone,
      whatsapp: s.whatsapp,
      lineId: s.lineId,
      lineUrl: s.lineUrl,
      address: s.address,
      currency: s.currency,
      timezone: s.timezone,
      checkInTime: s.checkInTime,
      checkOutTime: s.checkOutTime,
      cancellationPolicy: s.cancellationPolicy,
    }),
  },
  ai: {
    title: "AI assistant",
    description: "How the concierge talks to guests on the website, LINE, WhatsApp, Messenger and Instagram.",
    fields: () => [
      { name: "tone", label: "Tone", placeholder: "warm, concise, and helpful", hint: "A few words describing the voice." },
      {
        name: "maxWords",
        label: "Max words per reply",
        type: "number",
        hint: `${MAX_WORDS_RANGE.min}–${MAX_WORDS_RANGE.max}. Longer replies are allowed when a guest asks for detail.`,
      },
      {
        name: "extraInstructions",
        label: "Extra instructions",
        type: "textarea",
        hint: "Added to the end of the concierge prompt, e.g. house rules or things to always mention.",
        wide: true,
      },
    ],
    values: (s) => ({ tone: s.ai.tone, maxWords: String(s.ai.maxWords), extraInstructions: s.ai.extraInstructions, fastReplies: String(s.ai.fastReplies),
      ...Object.fromEntries(Object.entries(s.chatReplyLimits).map(([key, value]) => [`chatReplyLimits.${key}`, String(value)])),
    }),
  },
  email: {
    title: "Notifications",
    description: "What guests are sent, when, and on which app.",
    fields: () => [
      ...TODAYS_EMAIL_FIELDS,
      {
        name: "fromName",
        label: "Sender name",
        placeholder: "Same as business name",
        hint: "Name shown on guest emails; the sender address is managed separately.",
      },
      {
        name: "ownerNotificationEmail",
        label: "Owner notification email",
        type: "email",
        placeholder: "Override default recipient",
        hint: "Receives new-booking notifications and staff alerts; leave blank to use the server default.",
      },
      { name: "footer", label: "Footer", type: "textarea", hint: "Shown at the bottom of guest emails. Leave blank for none.", wide: true },
    ],
    values: (s) => ({
      fromName: s.email.fromName, ownerNotificationEmail: s.email.ownerNotificationEmail, footer: s.email.footer,
      preArrivalDaysBefore: String(s.bookingRules.preArrivalDaysBefore), reviewDaysAfter: String(s.bookingRules.reviewDaysAfter),
    }),
  },
};

export function toInput(section: Section, values: Record<string, string>, changedOnlyFrom?: Record<string, string>): SettingsInput {
  if (section === "bookingRules") {
    const keys = Object.keys(BOOKING_RULE_RANGES) as (keyof typeof BOOKING_RULE_RANGES)[];
    const bookingRules: Partial<EffectiveSettings["bookingRules"]> = {};
    for (const key of keys) {
      if (!changedOnlyFrom || values[key] !== changedOnlyFrom[key]) {
        bookingRules[key] = values[key].trim() === "" ? NaN : Number(values[key]);
      }
    }
    if (!changedOnlyFrom || values.sameDayCutoff !== changedOnlyFrom.sameDayCutoff) {
      bookingRules.sameDayCutoff = values.sameDayCutoff;
    }
    // Only ever one of the options on the screen; the server checks it again.
    if (!changedOnlyFrom || values.whenBedsFull !== changedOnlyFrom.whenBedsFull) bookingRules.whenBedsFull = values.whenBedsFull as WhenBedsFull;
    if (!changedOnlyFrom || values.firstPlace !== changedOnlyFrom.firstPlace) bookingRules.firstPlace = values.firstPlace as FirstPlace;
    return { bookingRules };
  }
  if (section === "ai") {
    const maxWords = values.maxWords.trim() === "" ? NaN : Number(values.maxWords);
    return { ai: { tone: values.tone, extraInstructions: values.extraInstructions, maxWords, fastReplies: values.fastReplies === "true" },
      chatReplyLimits: Object.fromEntries(Object.keys(CHAT_REPLY_LIMIT_RANGES).map(key => {
        const value = values[`chatReplyLimits.${key}`];
        return [key, value.trim() === "" ? NaN : Number(value)];
      })),
    };
  }
  if (section === "email") {
    // The days are booking rules; only those changed here are sent, so a save never rewrites them.
    const bookingRules: Partial<EffectiveSettings["bookingRules"]> = {};
    for (const { name } of TODAYS_EMAIL_FIELDS) {
      const key = name as "preArrivalDaysBefore" | "reviewDaysAfter";
      if (!changedOnlyFrom || values[key] !== changedOnlyFrom[key]) bookingRules[key] = values[key].trim() === "" ? NaN : Number(values[key]);
    }
    const email = { fromName: values.fromName, ownerNotificationEmail: values.ownerNotificationEmail, footer: values.footer };
    return { email, ...(Object.keys(bookingRules).length ? { bookingRules } : {}) };
  }
  return { [section]: values };
}

export function formatCompareValue(name: string, value: string | undefined): string {
  if (name === "fastReplies") return value === "true" ? "On" : "Off";
  const trimmed = (value ?? "").trim();
  const rule = massageRuleText(name, trimmed);
  if (rule) return rule;
  return trimmed ? trimmed : "(blank)";
}

export function formatTimerMinutes(value: string | undefined): string {
  const parsed = Number(value);
  return value?.trim() && Number.isInteger(parsed) && parsed > 0 ? `${parsed} min` : "not set";
}
