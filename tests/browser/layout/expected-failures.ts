import type { CaseName, ViewportName } from "./cases";

/*
 * Known layout bugs that still reproduce. A listed failure passes; an unlisted one fails the test,
 * and so does an entry that no longer fails ("stale: delete this entry"). A fix PR proves itself by
 * deleting its entries. Keys: case, viewport, state, locator and check, one entry per observed
 * thing (an option, a chip, a label), never a group. `id` names the finding in
 * output/layout-overflow/findings.json and `owner` the plan PR that fixes it. Cases and their
 * viewports come from cases.ts; the manifest test refuses any other pair and duplicate keys.
 */
type ExpectedFailure = {
  id: `F-${string}`;
  owner: `L${number}${string}`;
  case: CaseName;
  viewports: readonly ViewportName[];
  state: string;
  check: string;
  locator: string;
};

const PHONES = ["phone-360", "phone-390"] as const;
const TOUCH = ["phone-360", "phone-390", "tablet-768"] as const;
const ALL = [...TOUCH, "desktop-1280"] as const;

export const EXPECTED_FAILURES: readonly ExpectedFailure[] = [
  // Campaigns on phones: max-sm:min-w-0 crushes the search box.
  { id: "F-08", owner: "L8", case: "campaigns", viewports: PHONES, state: "list", check: "search-min-width", locator: "campaigns search" },

  // Roster: "Lunch 12:00–13:00" is cut by 2px in the w-32 column of each phone and tablet staff
  // card, and by 23px in the table-fixed day columns on desktop.
  ...["fxstaff0", "fxstaff1", "fxstaff2"].map((staff) => ({ id: "F-25", owner: "L9", case: "roster", viewports: TOUCH, state: "week", check: "label-fits", locator: `roster lunch label › card ${staff}` }) as const),
  ...["0:0", "1:0", "2:0"].map((cell) => ({ id: "F-25", owner: "L9", case: "roster", viewports: ["desktop-1280"], state: "week", check: "label-fits", locator: `roster lunch label › cell ${cell}` }) as const),
  // Staff calendar: the 09:50 chip's text (long guest and service names) runs under its inline
  // Mark arrived action; the 16:00 chip's shorter text clears it.
  { id: "F-19", owner: "L9", case: "staff-calendar", viewports: ["tablet-768", "desktop-1280"], state: "today", check: "chip-text-clear-of-action", locator: "appointment 09:50" },
  // Checkout rules on phones: "Managers only" wraps onto two lines in every sale switch.
  ...["products", "vouchers", "sessionPackages", "mixedPackages", "credit", "memberships"].map((kind) =>
    ({ id: "F-27", owner: "L8", case: "checkout-rules", viewports: PHONES, state: "sale switches", check: "option-label-one-line", locator: `sale switch › ${kind}/managers` }) as const),
  // Guest site header: a long brand wraps, the fixed header grows and covers the page top (pt-20).
  { id: "F-21", owner: "L5", case: "guest-header", viewports: PHONES, state: "top of page", check: "fixed-header-clear", locator: "site header" },
];
