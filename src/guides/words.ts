import type { Guide, GuidePath, GuideScreen, GuideStep, Name, Target } from "convex/shared/guides/types";
import { createTranslator, type AbstractIntlMessages } from "use-intl/core";
import { wayTo } from "./where";

const CUT = "\u0001";

/** Reads a control's name as the app shows it today: from the app's own messages, or the exact words. */
export function wordsFrom(locale: string, messages: AbstractIntlMessages) {
  const t = createTranslator({ locale, messages, timeZone: "Asia/Bangkok" }) as unknown as (key: string, values?: Record<string, unknown>) => string;
  const raw = (key: string) => key.split(".").reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], messages);
  /** With `starts` and nothing to fill in, the words before the first blank ("Saved {time}" gives "Saved"). */
  return (name: Name, starts?: true): string => {
    if (typeof name === "string") return name;
    const text = raw(name.msg);
    if (typeof text !== "string") throw new Error(`No message ${name.msg} in ${locale}`);
    if (!starts || name.values) return t(name.msg, name.values);
    return text.split("{")[0].trim() || t(name.msg, new Proxy({}, { get: () => CUT })).split(CUT)[0];
  };
}
export type Words = ReturnType<typeof wordsFrom>;

/** What somebody reads on a control. */
export const shownOn = ({ name, starts, shown }: Target, words: Words) => (shown ? words(shown) : words(name, starts));

/** A sentence in pieces, with {1}, {2} and {end} filled with the names on the screen now. */
export function parts(sentence: string, step: GuideStep, words: Words): { text: string; control?: true }[] {
  const label = (target: Target) => shownOn(target, words);
  return sentence.split(/(\{\w+\})/).filter(Boolean).map((piece) => {
    const slot = /^\{(\w+)\}$/.exec(piece)?.[1];
    if (!slot) return { text: piece };
    return { text: label(slot === "end" ? step.expect.on : step.moves[Number(slot) - 1].on), control: true };
  });
}
export const plain = (sentence: string, step: GuideStep, words: Words) => parts(sentence, step, words).map((part) => part.text).join("");

export const stepsOf = (guide: Guide, path: GuidePath, screen: GuideScreen): GuideStep[] => {
  const steps = path === "steps" ? guide.steps : path === "way" ? [wayTo(guide, screen)] : guide.whatIf?.steps ?? [];
  return screen === "phone" ? steps.map(onPhone) : steps;
};
const phoneTarget = (target: Target): Target => (target.phoneRole ? { ...target, role: target.phoneRole } : target);
const onPhone = (step: GuideStep): GuideStep => ({
  ...step, moves: step.moves.map((move) => ({ ...move, on: phoneTarget(move.on) })), expect: { ...step.expect, on: phoneTarget(step.expect.on) },
});
