import { Share2 } from "lucide-react";
import { useCallback, useState } from "react";
import type { Guide, GuideLanguage, GuideScreen } from "convex/shared/guides/types";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useIsMobile } from "@/hooks/use-mobile";
import { GUIDE_TEXT, useGuideLanguage, type TextKey } from "./guide-text";
import { late } from "./Late";

const ShareSheet = late(() => import("./share/ShareSheet"));

/** The screen a guide plays on (the reader's own kind when it is made for both), and whether Share lies over it. */
export function useGuideScreen(guide: Guide, share = false) {
  // `tries`: a press after a failure starts over.
  const [{ sharing, tries }, setShare] = useState<{ sharing: boolean | "failed"; tries: number }>({ sharing: share, tries: 0 });
  const setSharing = useCallback((next: boolean | "failed") => setShare((old) => ({ sharing: next, tries: old.tries + (next === true ? 1 : 0) })), []);
  const narrow = useIsMobile(), [chosen, setChosen] = useState<GuideScreen>(), mine: GuideScreen = narrow ? "phone" : "computer";
  const screen = chosen && guide.screens.includes(chosen) ? chosen : guide.screens.includes(mine) ? mine : guide.screens[0];
  return { narrow, sharing: sharing === true, tools: { guide, screen, setScreen: setChosen, sharing, tries, setSharing } };
}

/** What the reader can set, and Share. */
export function GuideTools({ guide, screen, setScreen, sharing, tries, setSharing, compact }: ReturnType<typeof useGuideScreen>["tools"] & { /** Icons only where the title needs the room. */ compact?: boolean }) {
  const [language, setLanguage] = useGuideLanguage();
  const t = (key: TextKey) => GUIDE_TEXT[key][language], failed = useCallback(() => setSharing("failed"), [setSharing]);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup variant="segmented" sizing="fit" value={language} onValueChange={(next: GuideLanguage) => setLanguage(next)} aria-label={t("language")}><ToggleGroupItem value="en" aria-label="English">EN</ToggleGroupItem><ToggleGroupItem value="th" aria-label="ไทย">ไทย</ToggleGroupItem></ToggleGroup>
      {guide.screens.length > 1 && !compact ? (
        <ToggleGroup variant="segmented" sizing="fit" value={screen} onValueChange={setScreen} aria-label={t("screen")}><ToggleGroupItem value="phone">{t("phone")}</ToggleGroupItem><ToggleGroupItem value="computer">{t("computer")}</ToggleGroupItem></ToggleGroup>
      ) : null}
      <Button size="sm" variant="outline" aria-label={t("share")} onPointerEnter={ShareSheet.warm} onFocus={ShareSheet.warm} onClick={() => setSharing(true)} className={compact ? "px-2.5" : undefined}><Share2 aria-hidden className="size-4" />{compact ? null : t("share")}</Button>
      {sharing ? <ShareSheet key={tries} guide={guide} language={language} onFailed={failed} onClose={() => setSharing(false)} /> : null}
    </div>
  );
}
