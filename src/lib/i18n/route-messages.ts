import type { PublicMessages } from "@/lib/i18n/public-content";

export type MessageNamespace = keyof PublicMessages;

/**
 * Shared namespaces shipped by `__root.tsx` on every guest/auth page (header/footer chrome,
 * analytics consent, SEO head, and the global concierge chat launcher/overlay).
 *
 * Keep new Wave 2+ page namespaces out of this list so home and villa payloads stay lean.
 */
export const SHARED_GUEST_NAMESPACES = [
  "A11y",
  "Booking",
  "Chat",
  "Connection",
  "Consent",
  "Coupon",
  "Footer",
  "GoogleReviews",
  "GuestPolicy",
  "Nav",
  "Pricing",
  "Properties",
  "Resort",
  "SEO",
  "Villa",
] as const satisfies readonly MessageNamespace[];

/**
 * Route-scoped namespaces omitted from the default root shell payload and loaded only on their
 * owning routes. The coupon scanner is admin only; its words are in messages/commerce.
 */
export const ROUTE_SCOPED_NAMESPACES = {
  // Home opens the villa 360 tour overlay in place (HomeVillas → TourViewer), so it needs the tour text too.
  // `Invite`: a friend's invite banner on home, villa and booking pages.
  home: ["Home", "Invite", "Rooms", "Tour", "TourConclusions"],
  // Rooms, My trip and the booking page (its own `goodToKnow` loader) can show the Good to know panel.
  room: ["GoodToKnow", "Invite", "Rooms", "Tour", "TourConclusions"],
  pay: ["HostedPay", "Pay", "PayTrust", "ServiceCatalog", "ServicePayment"],
  guestPay: ["GuestPay", "Pay", "PayTrust"],
  // `Stay`: the stay text the success page's stay pass and My trip's stay card share.
  success: ["HostedPay", "Invite", "Stay"],
  trip: ["GoodToKnow", "Invite", "Stay", "Trip"],
  // Receipt on phone: the guest's receipt from the customer display's QR.
  receipt: ["GuestReceipt"],
  findTrip: ["FindTrip"],
  account: ["Account", "AccountBookingActions", "AccountContacts", "AccountSelfService", "Invite"],
  experiences: ["Experiences", "ServiceCatalog"],
  services: ["ServiceCatalog", "ServicePayment"],
  chat: ["ServiceCatalog"],
  legal: ["Legal"],
  faq: ["Faq"],
  goodToKnow: ["GoodToKnow"],
  // The booking page loads this beside `goodToKnow`: the invite banner and the coupon note.
  invite: ["Invite"],
} as const satisfies Record<string, readonly MessageNamespace[]>;

export type RouteMessageGroup = keyof typeof ROUTE_SCOPED_NAMESPACES;

/**
 * Secret-link routes keep no route loader (W13a-1); `__root.tsx` passes only this closed scope
 * enum (never a token or raw path) so those documents receive their own namespaces during SSR.
 */
export type SecretMessageScope = "pay" | "guestPay" | "success" | "trip" | "receipt";

export function isSecretMessageScope(value: unknown): value is SecretMessageScope {
  return value === "pay" || value === "guestPay" || value === "success" || value === "trip" || value === "receipt";
}

export function isRouteMessageGroup(value: unknown): value is RouteMessageGroup {
  return typeof value === "string" && Object.hasOwn(ROUTE_SCOPED_NAMESPACES, value);
}

/** Minimal Legal titles needed by SiteFooter on every guest page without shipping full legal text. */
type SharedLegalMessages = {
  privacy: { title: string };
  terms: { title: string };
};

export type ShellMessages = Partial<Omit<PublicMessages, "Legal">> & {
  Legal?: PublicMessages["Legal"] | SharedLegalMessages;
};
