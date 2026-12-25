import { lazyPart } from "../load/lazy-part";

/** What the steps are filled in with, each loaded on its own. Not in page/parts.tsx: importing that from StepPanel, which it lists, would make an import cycle. */
export const STEP_PARTS = {
  BodyStep: lazyPart(() => import("../massage/BodyStep")),
  RunTimer: lazyPart(() => import("../massage/RunTimer")),
  NoteStep: lazyPart(() => import("../massage/NoteStep")),
  RegisterStep: lazyPart(() => import("../stay/RegisterStep")),
  KeyStep: lazyPart(() => import("../stay/KeyStep")),
  FormFill: lazyPart(() => import("../forms/FormFill")),
  HealthEntry: lazyPart(() => import("../health/HealthEntry")),
  StartStep: lazyPart(() => import("./StartStep")),
};
