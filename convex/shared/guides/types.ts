/**
 * The guide language: one script per job that the player shows, the reader practises, the paper prints and CI checks.
 * Plain data without browser code, because Ask AI reads it on the server.
 */
import type { StaffPageHref } from "../staffPages";

export type GuideLanguage = "en" | "th";
/** What a guide says itself. Every guide speaks both languages. */
export type Say = Record<GuideLanguage, string>;
export type GuideScreen = "phone" | "computer";

/**
 * The name of a control as the app shows it: a message key where the screen is translated, the exact words where the
 * screen has fixed English. A key follows a renamed button by itself; exact words fail the check until they are updated.
 */
export type Name = string | { msg: string; values?: Record<string, string | number> };
export type TargetRole = "button" | "textbox" | "searchbox" | "spinbutton" | "combobox" | "option" | "radio" | "checkbox" | "tab" | "menuitem" | "gridcell" | "group" | "text" | "link";
export type Target = {
  role: TargetRole;
  /** Where a phone draws the same thing as another kind of control: the roster's day is a button there, a cell here. */
  phoneRole?: TargetRole;
  name: Name;
  /** The name only starts with these words ("Saved 10:02"). */
  starts?: true;
  /** The words on it, where its name says more ("Receive" on "Receive PO-104"). Sentences use these. */
  shown?: Name;
  /** Look only inside this part of the screen. */
  within?: { role: "dialog" | "group" | "region" | "listitem" | "row" | "article"; name: Name; starts?: true };
};

export type Move =
  | { act: "tap"; on: Target }
  | { act: "type"; on: Target; text: string }
  | { act: "look"; on: Target };

/** What must be on the screen once the step is done: the player lights it up, practice waits for it, CI asserts it. Take it from what was saved, never from the press itself. */
export type Expect = { on: Target; value?: string; checked?: true };

/**
 * One step. In `do` and `why`, {1} and {2} are the current names of the controls in move 1 and 2, and {end} is the name
 * of the thing that proves the step, so a sentence never repeats a button's words.
 */
export type GuideStep = { id: string; do: Say; why?: Say; moves: Move[]; expect: Expect };

export type Guide = {
  /** Fixed for good: links, saved chats and counts keep it. "stock.count". Its title and page stand in ./list.ts. */
  id: string;
  title: Say;
  /** What it is for, in a few English words: Ask AI picks a guide by its ID, its page and this. The How-to list searches it. */
  use: string;
  /** Extra words people search for, in both languages. */
  words?: string;
  /** Who can do this in the app, when not everybody who opens the page can. */
  who?: Say;
  /** The sample screen it plays on (src/guides/scenes). */
  scene: string;
  /** Screens it is checked on; the first is where people mostly do the job. */
  screens: [GuideScreen, ...GuideScreen[]];
  /**
   * The page it is done on. Its name and the way there come from the app's menu, so they are never written down.
   * `enter`: what to press once there, when the job starts one page further. `there`: the proof of having arrived.
   */
  page: { href: StaffPageHref; enter?: Target; there: Target };
  steps: GuideStep[];
  whatIf?: { ask: Say; steps: GuideStep[] };
};
/** The job itself, what to do when it goes differently, and the way to the page. */
export type GuidePath = "steps" | "whatIf" | "way";
