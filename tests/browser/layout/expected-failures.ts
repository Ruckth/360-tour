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

export const EXPECTED_FAILURES: readonly ExpectedFailure[] = [
  // Guest site header: a long brand wraps, the fixed header grows and covers the page top (pt-20).
  { id: "F-21", owner: "L5", case: "guest-header", viewports: PHONES, state: "top of page", check: "fixed-header-clear", locator: "site header" },
];
