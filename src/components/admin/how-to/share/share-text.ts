import type { Guide, GuideLanguage } from "convex/shared/guides/types";
import { pathOf } from "@/guides/where";
import type { Words } from "@/guides/words";

/** The guide's own page. LINE opens links in its own browser, where Google sign-in is refused, unless it is told not to. */
export const linkOf = (guide: Guide) => `${location.origin}/admin/how-to/${guide.id}?openExternalBrowser=1`;
/** The same link as people read it. */
export const shownLink = (guide: Guide) => `${location.host}/admin/how-to/${guide.id}`;

/** "Menu › Stock › Counts, then Whole branch". */
export const goTo = ({ page, screens }: Guide, language: GuideLanguage, words: Words) =>
  pathOf(page.href, screens[0]).join(" › ") + (page.enter ? `${language === "th" ? " แล้วกด " : ", then "}${words(page.enter.name, page.enter.starts)}` : "");
