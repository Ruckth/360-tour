import { locales, type Locale } from "@/i18n/routing";

/**
 * The one list of guest shopping events (shop plan contract E). Each pull request that sends one lists
 * it. `trackGuestEvent` in analytics.ts sends them under the measurement choice, only while the owner's
 * `guestCommerceAnalytics` switch is on and never from a secret-link page.
 *
 * Only these enumerated fields survive, checked at runtime: no free text, IDs, URLs, emails or codes.
 * Sales totals come from the money records, never from these events.
 */

export const GUEST_EVENT_NAMES = [
  "view_item", "begin_checkout", "add_to_trip", "select_pay_method",
  "qr_shown", "payment_succeeded", "payment_failed", "review_link_opened",
] as const;
export const GUEST_SURFACES = ["public", "trip", "pay", "menu"] as const;
export const GUEST_ITEM_KINDS = ["stay", "service", "addon", "product", "gift", "pass"] as const;
export const GUEST_PAY_METHODS = ["transfer", "promptpay", "card"] as const;
/**
 * ISO 4217 codes a guest price can be in: the resort's baht and the currencies of the guest markets.
 * A checkout that starts selling in another currency adds it here.
 */
export const GUEST_CURRENCIES = ["THB", "USD", "EUR", "GBP", "AUD", "SGD", "CNY", "JPY", "KRW", "INR", "RUB"] as const;

export type GuestEventName = (typeof GUEST_EVENT_NAMES)[number];
export type GuestPayMethod = (typeof GUEST_PAY_METHODS)[number];
export type GuestEventProps = {
  surface: (typeof GUEST_SURFACES)[number];
  itemKind?: (typeof GUEST_ITEM_KINDS)[number];
  method?: GuestPayMethod;
  currency?: (typeof GUEST_CURRENCIES)[number];
  locale?: Locale;
};

/** The properties an event is sent with, keyed as PostHog stores them. */
export type GuestEventProperties = {
  surface: string; item_kind?: string; method?: string; currency?: string; locale?: string;
};

const oneOf = (list: readonly string[]) => (value: unknown) => typeof value === "string" && list.includes(value);
const FIELDS = {
  surface: oneOf(GUEST_SURFACES),
  item_kind: oneOf(GUEST_ITEM_KINDS),
  method: oneOf(GUEST_PAY_METHODS),
  currency: oneOf(GUEST_CURRENCIES),
  locale: oneOf(locales),
} as const;

export function isGuestEventName(name: unknown): name is GuestEventName {
  return oneOf(GUEST_EVENT_NAMES)(name);
}

/**
 * The allowlisted properties, or null when the event must not be sent: an unknown name, no valid
 * surface, or any known field with a value outside its list. Every other key is dropped.
 */
export function guestEventProperties(name: unknown, properties: Record<string, unknown>): GuestEventProperties | null {
  if (!isGuestEventName(name)) return null;
  const result: Record<string, string> = {};
  for (const [key, valid] of Object.entries(FIELDS)) {
    const value = properties[key];
    if (value === undefined) continue;
    if (!valid(value)) return null;
    result[key] = value as string;
  }
  return result.surface ? (result as GuestEventProperties) : null;
}

/** The same check for the typed call. */
export function guestEventPayload(name: GuestEventName, props: GuestEventProps): GuestEventProperties | null {
  if (!props || typeof props !== "object") return null;
  return guestEventProperties(name, {
    surface: props.surface, item_kind: props.itemKind, method: props.method, currency: props.currency, locale: props.locale,
  });
}

// The owner's switch. Off until the app passes the saved setting (WIRE-1); a missing setting stays off.
let guestCommerceAnalytics = false;

export function setGuestCommerceAnalytics(enabled: boolean) {
  guestCommerceAnalytics = enabled === true;
}

export function guestCommerceAnalyticsEnabled() {
  return guestCommerceAnalytics;
}
