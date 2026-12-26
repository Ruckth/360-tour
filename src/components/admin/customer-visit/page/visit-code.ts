import { STEP_PARTS } from "../steps/bodies";
import { CARDS } from "./cards";
import { VISIT_PARTS } from "./parts";

/**
 * Fetches the code of every step and card (about 100 kB, kept by the browser). A visit says which it has only
 * once it is there, and one after another each would be waited for. Panels stay with whoever opens them.
 */
export function loadVisitCode() {
  for (const part of [VISIT_PARTS.StepPanel, ...Object.values(STEP_PARTS), ...Object.values(CARDS)]) part.preload();
}

/** Fetches the code of the tabs this person has. */
export function loadTabCode(tabs: readonly string[]) {
  if (tabs.includes("files")) VISIT_PARTS.FilesTab.preload();
  if (tabs.includes("money")) VISIT_PARTS.MoneyTab.preload();
  if (tabs.includes("visit")) loadVisitCode();
}
