import type { Guide, GuideLanguage, GuidePath, GuideScreen } from "convex/shared/guides/types";

/**
 * What the page asks the locked frame, and what the frame answers: plain messages, the only thing that crosses between
 * them. The page sends the whole guide, so an open tab and a newer frame still agree on the steps after a release.
 */
export type Load = {
  guide: Guide;
  /** The language the app's own screens are in. The guide's sentences are the page's business. */
  words: GuideLanguage;
  dark: boolean;
  screen: GuideScreen;
};
type OneStep = { run: number; path: GuidePath; index: number; /** Start from a new copy of the screen, with the earlier steps already done. */ fresh: boolean };
export type ToStage =
  | ({ type: "load"; run: number } & Load)
  | ({ type: "play" } & OneStep)
  | ({ type: "practise" } & OneStep)
  /** One step just before its press, with the control framed: what a picture of the step shows. */
  | ({ type: "pose" } & OneStep)
  | { type: "check"; run: number; path: GuidePath }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "camera"; scale: number };

export type Box = { x: number; y: number; w: number; h: number };
export type CheckLine = { ok: boolean; id: string; problem?: string };
export type FromStage = { guideStage: true; run: number } & (
  | { type: "boot" }
  | { type: "ready"; ms: number }
  | { type: "aim"; box: Box; around: Box; move: number }
  | { type: "done"; index: number }
  | { type: "asked"; index: number; move: number }
  | { type: "broken"; index: number; problem: string; /** The reader had not been asked for anything yet. */ early?: true }
  | { type: "line"; line: CheckLine }
  | { type: "checked"; ok: boolean; ms: number }
);

declare global { interface Window { /** Set by the checks only, so they do not sit through every guide at a reader's pace. */ guideHurry?: number } }
