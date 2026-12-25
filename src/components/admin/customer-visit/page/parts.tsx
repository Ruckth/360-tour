import LoadFailed, { lazyPart, type PartFailure } from "../load/lazy-part";

/** A whole tab that didn't arrive says so where the tab would stand, at the tab's own padding. */
const tabFailed = (space: string) => ({ failed: (_: unknown, failure: PartFailure) => <div className={`mx-auto w-full max-w-6xl px-4 sm:px-6 ${space}`}><LoadFailed {...failure} /></div> });

/**
 * The page's tabs and panels, each loaded when it opens. Complete: the owner of a part only edits its
 * file. Import this only from page/ and the routes. A part that shows another part (a step that fills in a
 * form) loads that file with its own lazyPart(), because importing this one from a file it lists makes an import cycle.
 */
export const VISIT_PARTS = {
  StepPanel: lazyPart(() => import("../steps/StepPanel")),
  FormFill: lazyPart(() => import("../forms/FormFill")),
  WarningsPanel: lazyPart(() => import("../health/WarningsPanel")),
  ComparePanel: lazyPart(() => import("../views/ComparePanel")),
  ContactPanel: lazyPart(() => import("../contact/ContactPanel")),
  BookNextPanel: lazyPart(() => import("../contact/BookNextPanel")),
  BookAgain: lazyPart(() => import("../contact/BookAgain")),
  FilesTab: lazyPart(() => import("../files/FilesTab"), "default", tabFailed("py-4")),
  MoneyTab: lazyPart(() => import("../money/MoneyTab"), "default", tabFailed("pb-6")),
  PaperView: lazyPart(() => import("../papers/PaperView")),
  VisitList: lazyPart(() => import("../list/VisitList")),
};
