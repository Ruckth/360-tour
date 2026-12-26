import type { Guide } from "./types";

/** Words that say nothing about which job it is. */
const EMPTY = new Set(["a", "an", "the", "how", "to", "do", "i", "of", "on", "in", "for", "my", "our", "and", "or", "is", "at"]);
/** Words many jobs share: alone they don't tie a question to a guide. */
const COMMON = new Set(["add", "new", "change", "set", "edit", "update", "make", "create", "remove", "delete", "see", "show", "check", "enter"]);
const words = (text: string) => [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word && !EMPTY.has(word)).map((word) => word.replace(/(?<=\w{3})s$/, "")))].sort();

/**
 * The guide for what was asked: one whose topic says the same words, else one done on the named page that shares a word
 * of substance with what was asked, else none. `exact` is false for the second kind, so the job is still counted as one
 * that may need its own guide.
 */
export function matchGuide(guides: readonly Guide[], topic: string, page?: string): { guide: Guide; exact: boolean } | null {
  const asked = words(topic), said = asked.join(" ");
  if (!said) return null;
  const same = guides.filter((guide) => guide.topics.some((each) => words(each).join(" ") === said));
  const exact = same.find((guide) => guide.page.href === page) ?? same[0];
  if (exact) return { guide: exact, exact: true };
  let best: Guide | undefined, most = 0;
  for (const guide of guides) {
    if (guide.page.href !== page) continue;
    const known = new Set(guide.topics.flatMap(words)), shared = asked.filter((word) => known.has(word) && !COMMON.has(word)).length;
    if (shared > most) [best, most] = [guide, shared];
  }
  return best ? { guide: best, exact: false } : null;
}
