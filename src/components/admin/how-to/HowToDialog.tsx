import { guideById } from "convex/shared/guides";
import type { Guide } from "convex/shared/guides/types";
import { ButtonLink } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { usePathname } from "@/platform/navigation";
import { GUIDE_TEXT, useGuideLanguage } from "./guide-text";
import { GuideTools, useGuideScreen } from "./GuidePanel";
import { Crumbs, OpenPage } from "./GuideWords";
import { useSawGuide, type GuideUse } from "./use-saw-guide";
import { Walkthrough } from "./Walkthrough";

/** A guide over the page it is about, or full screen on a phone, where the frame has the phone's own size. */
export default function HowToDialog({ guide: id, start, from, onUse, onClose }: { guide: string; /** Without it, the guide starts with the way to the page. */ start?: number; from?: "whatIf"; /** Who counts it, where the guide was already open. */ onUse?: (use: GuideUse) => void; onClose: () => void }) {
  const guide = guideById(id);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      {guide ? <Content guide={guide} start={start} from={from} onUse={onUse} /> : null}
    </Dialog>
  );
}

function Content({ guide, start, from, onUse }: { guide: Guide; start?: number; from?: "whatIf"; onUse?: (use: GuideUse) => void }) {
  const [language] = useGuideLanguage(), { narrow, sharing, tools } = useGuideScreen(guide), { screen } = tools, saw = useSawGuide(guide.id);
  const here = usePathname() === guide.page.href;
  return (
    <DialogContent lang={language} data-how-to={guide.id} className={cn("flex flex-col gap-0 overflow-hidden p-0 max-md:h-dvh max-md:max-h-dvh max-md:rounded-none max-md:pb-0 max-md:pt-[env(safe-area-inset-top)]", screen === "computer" ? "md:max-w-[76rem]" : "md:max-w-4xl")}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-2.5 pl-4 pr-12 pointer-coarse:pr-14">
        <div className="min-w-0 flex-1">
          <DialogTitle className="text-base leading-snug">{guide.title[language]}</DialogTitle>
          <DialogDescription className={cn("text-xs", !guide.who && "sr-only")}>{guide.who ? `${GUIDE_TEXT.who[language]} ${guide.who[language]}` : GUIDE_TEXT.wait[language]}</DialogDescription>
        </div>
        <GuideTools {...tools} compact={narrow} />
      </div>
      <Walkthrough guide={guide} language={language} screen={screen} start={start} from={from} fill narrow={narrow} waits={sharing} onUse={onUse ?? saw} />
      {narrow ? null : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-4 py-2 text-sm text-muted-foreground">
          {here ? null : <><Crumbs href={guide.page.href} /><OpenPage href={guide.page.href} language={language} variant="ghost" /></>}
          <ButtonLink href="/admin/how-to" size="sm" variant="ghost" className="ml-auto">{GUIDE_TEXT.others[language]}</ButtonLink>
        </div>
      )}
    </DialogContent>
  );
}
