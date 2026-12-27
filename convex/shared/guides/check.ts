import { staffPageAt } from "../staffPages";
import { GUIDE_LIST } from "./list";
import type { Guide, GuideStep, Name, Say, Target } from "./types";

/** The app's messages in one language, as far as a guide reads them. */
export type Texts = { [key: string]: string | Texts };
export type Messages = Record<"en" | "th", Texts>;
const at = (texts: Texts, key: string) => key.split(".").reduce<string | Texts | undefined>((part, each) => (typeof part === "object" ? part[each] : undefined), texts);

/**
 * What is wrong with the guides as written, in sentences; the frame's build and the unit tests fail on any of them.
 * `messagesFor` gives the texts of a guide's sample screen, or nothing when there is no screen of that name.
 */
export function checkGuides(guides: Record<string, Guide>, messagesFor: (scene: string) => Messages | undefined): string[] {
  const wrong: string[] = [];
  for (const id of Object.keys(GUIDE_LIST)) if (!guides[id]) wrong.push(`${id} is listed but has no script`);
  for (const [key, guide] of Object.entries(guides)) {
    const say = (problem: string) => wrong.push(`${key}: ${problem}`);
    const listed = GUIDE_LIST[key as keyof typeof GUIDE_LIST];
    if (!listed) say("is not in shared/guides/list.ts");
    if (guide.id !== key || (listed && guide.page.href !== listed.page)) say("its id or page differs from the list");
    if (!staffPageAt(guide.page.href) || staffPageAt(guide.page.href)!.href !== guide.page.href) say(`${guide.page.href} is not a staff page`);
    const messages = messagesFor(guide.scene);
    if (!messages) say(`there is no sample screen called ${guide.scene}`);
    // Five steps are what people keep in their head; a longer job is two guides.
    for (const [path, steps] of [["steps", guide.steps], ["whatIf", guide.whatIf?.steps]] as const) {
      if (steps && (steps.length < 1 || steps.length > 5)) say(`${path} has ${steps.length} steps; write 1 to 5`);
      if (steps && new Set(steps.map((step) => step.id)).size !== steps.length) say(`${path} uses a step id twice`);
    }
    const spoken = (words: Say, where: string) => {
      if (!words.en.trim() || !/[\u0E00-\u0E7F]/.test(words.th)) say(`${where} needs both English and Thai`);
    };
    spoken(guide.title, "title");
    // Every message to Ask AI carries this line.
    if (!guide.use.trim() || guide.use.length > 70) say(`use has ${guide.use.length} characters; write 1 to 70`);
    if (guide.who) spoken(guide.who, "who");
    if (guide.whatIf) spoken(guide.whatIf.ask, "whatIf.ask");
    const named = (name: Name, where: string) => {
      if (typeof name === "string" || !messages) return;
      for (const language of ["en", "th"] as const) if (typeof at(messages[language], name.msg) !== "string") say(`${where}: no message ${name.msg} in ${language}`);
    };
    const target = ({ name, shown, within }: Target, where: string) => {
      named(name, where);
      if (shown) named(shown, where);
      if (within) named(within.name, where);
    };
    const step = (each: GuideStep) => {
      const slots = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(([, slot]) => slot!).sort();
      for (const words of [each.do, each.why]) {
        if (!words) continue;
        spoken(words, `step ${each.id}`);
        if (slots(words.en).join() !== slots(words.th).join()) say(`step ${each.id}: English and Thai name different controls`);
        for (const slot of slots(words.en)) if (slot !== "end" && !each.moves[Number(slot) - 1]) say(`step ${each.id}: {${slot}} points at no move`);
      }
      for (const move of each.moves) target(move.on, `step ${each.id}`);
      target(each.expect.on, `step ${each.id}`);
    };
    [...guide.steps, ...(guide.whatIf?.steps ?? [])].forEach(step);
    if (guide.page.enter) target(guide.page.enter, "page.enter");
    target(guide.page.there, "page.there");
  }
  return wrong;
}
