import type { ViewportName } from "./check-layout";

/*
 * Known layout bugs that still reproduce. A listed failure passes; an unlisted one fails the test,
 * and so does an entry that no longer fails ("stale: delete this entry"). A fix PR proves itself by
 * deleting its entries. Keys: case, viewport, state, locator and check. `id` names the finding in
 * output/layout-overflow/findings.json and `owner` the plan PR that fixes it.
 */
export type ExpectedFailure = {
  id: `F-${string}`;
  owner: `L${number}${string}`;
  case: string;
  viewports: readonly ViewportName[];
  state: string;
  check: string;
  locator: string;
};

const PHONES = ["phone-360", "phone-390"] as const;
const TOUCH = ["phone-360", "phone-390", "tablet-768"] as const;
const ALL = [...TOUCH, "desktop-1280"] as const;

export const EXPECTED_FAILURES: readonly ExpectedFailure[] = [
  // Chats: the list column grows past 22rem and spills into the chat; Shortcuts sits under it.
  { id: "F-01", owner: "L6", case: "chats", viewports: ["desktop-1280"], state: "queue", check: "pane-scroll-x", locator: "«chat list»" },
  { id: "F-01", owner: "L6", case: "chats", viewports: ["desktop-1280"], state: "chat selected", check: "pane-scroll-x", locator: "«chat list»" },
  { id: "F-01", owner: "L6", case: "chats", viewports: ["desktop-1280"], state: "queue", check: "header-action-inside", locator: "chat list header › Shortcuts" },
  // Chats on phones: max-md:contents turns Quality and SMS follow-up into full-width rows.
  { id: "F-22", owner: "L6", case: "chats", viewports: PHONES, state: "queue", check: "header-action-stretched", locator: "chat list header" },

  // Checkout: the line's highlight is on its toggle only; the stepper and opened editor sit outside.
  { id: "F-13", owner: "L7", case: "checkout", viewports: ALL, state: "line editor open", check: "row-surface-focus", locator: "order line" },
  { id: "F-13", owner: "L7", case: "checkout", viewports: ["desktop-1280"], state: "line editor open", check: "row-surface-hover", locator: "order line" },
  // Orders › Discarded: Restore… sits outside the row's highlight.
  { id: "F-18", owner: "L7", case: "checkout-orders", viewports: ALL, state: "discarded orders", check: "row-surface-focus", locator: "discarded order row" },
  { id: "F-18", owner: "L7", case: "checkout-orders", viewports: ["desktop-1280"], state: "discarded orders", check: "row-surface-hover", locator: "discarded order row" },
  // Hotel › Today: Take payment sits outside the guest row's highlight.
  { id: "F-14", owner: "L7", case: "hotel-today", viewports: ALL, state: "balance due open", check: "row-surface-focus", locator: "today guest row" },
  { id: "F-14", owner: "L7", case: "hotel-today", viewports: ["desktop-1280"], state: "balance due open", check: "row-surface-hover", locator: "today guest row" },

  // Campaigns on phones: max-sm:min-w-0 crushes the search box; the row's ⋯ sits outside its highlight.
  { id: "F-08", owner: "L8", case: "campaigns", viewports: PHONES, state: "list", check: "search-min-width", locator: "campaigns search" },
  { id: "F-16", owner: "L7", case: "campaigns", viewports: PHONES, state: "list", check: "row-surface-focus", locator: "campaign row" },
  // EditorSheet: px-5/sm:px-6 leave the title's box under the absolute ×.
  { id: "F-20", owner: "L4a", case: "campaigns", viewports: ALL, state: "editor sheet open", check: "close-clear-of-title", locator: "sheet title" },

  // Roster: table-fixed day columns cut "Lunch 12:00–13:00" on desktop.
  { id: "F-25", owner: "L9", case: "roster", viewports: ["desktop-1280"], state: "week", check: "label-fits", locator: "roster lunch label" },
  // Staff calendar: chip text runs under the inline Mark arrived action.
  { id: "F-19", owner: "L9", case: "staff-calendar", viewports: ["tablet-768", "desktop-1280"], state: "today", check: "chip-text-clear-of-action", locator: "appointment chip" },
  // Checkout rules on phones: "Managers only" wraps onto two lines in the sale switches.
  { id: "F-27", owner: "L8", case: "checkout-rules", viewports: PHONES, state: "sale switches", check: "option-label-one-line", locator: "sale switch option" },
  // Receipt refund form: five fixed columns cut a refund method's label at 360px.
  { id: "F-29", owner: "L4b", case: "receipt-refund", viewports: ["phone-360"], state: "refund form open", check: "option-label-fits", locator: "refund method option" },
  // Guest site header: a long brand wraps, the fixed header grows and covers the page top (pt-20).
  { id: "F-21", owner: "L5", case: "guest-header", viewports: PHONES, state: "top of page", check: "fixed-header-clear", locator: "site header" },
];
