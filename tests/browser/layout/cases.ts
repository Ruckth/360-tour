/** The suite's widths: phones and a tablet with touch, a desktop with a mouse. */
export const VIEWPORTS = [
  { name: "phone-360", viewport: { width: 360, height: 780 }, hasTouch: true },
  { name: "phone-390", viewport: { width: 390, height: 844 }, hasTouch: true },
  { name: "tablet-768", viewport: { width: 768, height: 1024 }, hasTouch: true },
  { name: "desktop-1280", viewport: { width: 1280, height: 800 }, hasTouch: false },
] as const;
export type Viewport = (typeof VIEWPORTS)[number];
export type ViewportName = Viewport["name"];

const ALL = VIEWPORTS.map((vp) => vp.name);

/**
 * Every layout case and the viewports it runs at. layout.spec.ts registers one test per pair from
 * this list, and expected-failures.ts may only name these pairs (the manifest test checks both).
 */
export const CASES = {
  chats: ALL,
  checkout: ALL,
  "checkout-orders": ALL,
  campaigns: ALL,
  // Marketing's section links: they overflow on phones and fit from the tablet up.
  "marketing-nav": ALL,
  roster: ALL,
  "staff-calendar": ALL,
  "hotel-today": ALL,
  // Screens and parts with long values (layout-values-fixture.tsx), and Settings › Team.
  "account-settings": ALL,
  "settings-team": ALL,
  "coupon-chip": ["phone-360", "phone-390"],
  "stock-activity": ["phone-360", "desktop-1280"],
  // Phones open the hotel calendar as a list; wider screens open the month.
  "hotel-agenda": ["phone-360", "phone-390"],
  "guest-header": ALL,
  "checkout-rules": ALL,
  "receipt-refund": ALL,
  "settings-email": ALL,
  "stock-access": ALL,
  // Checkout parts with no fuller fixture, in a phone-wide column (checkout-parts-fixture.tsx).
  "use-credit": ["phone-360", "phone-390"],
  "return-lots": ["phone-360", "phone-390"],
  // Bordered groups around controls that grow to 44px on touch (plan L4b).
  "staff-services": ALL,
  "chat-composer": ALL,
  "short-link": ALL,
  // A segmented group whose options set their own 44px minimum, with a mouse as well as on touch.
  "record-payment": ALL,
  // Admin rows with their own links or buttons that no fuller fixture renders (admin-rows-fixture.tsx).
  "admin-today": ALL,
  "profit-cards": ALL,
  // A villa's editor (header, 360 rooms, Pricing & OTA) and the guest room page, with long names;
  // Marketing › Profitability's report filters.
  "property-editor": ALL,
  "room-detail": ALL,
  "profit-filters": ALL,
} as const satisfies Record<string, readonly ViewportName[]>;
export type CaseName = keyof typeof CASES;
