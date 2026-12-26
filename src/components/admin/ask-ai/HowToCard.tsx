import { Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { guideById } from "convex/shared/guides";
import type { Guide } from "convex/shared/guides/types";
import { GUIDE_TEXT, useGuideLanguage } from "@/components/admin/how-to/guide-text";
import { GuideTools, useGuideScreen } from "@/components/admin/how-to/GuidePanel";
import { Crumbs, OpenPage, useMayOpen } from "@/components/admin/how-to/GuideWords";
import { late } from "@/components/admin/how-to/Late";
import { useSawGuide } from "@/components/admin/how-to/use-saw-guide";
import { Walkthrough } from "@/components/admin/how-to/Walkthrough";
import type { HowToCardProps } from "./HowToAnswer";

const HowToDialog = late(() => import("@/components/admin/how-to/HowToDialog"));

/** A guide in the chat. One that is gone, or about a page closed to this person, leaves the answer alone. */
export default function HowToCard(props: HowToCardProps) {
  const guide = guideById(props.shown.guide), mayOpen = useMayOpen();
  const [language] = useGuideLanguage();
  if (!guide || !mayOpen(guide.page.href)) return null;
  if (props.plays) return <Playing guide={guide} {...props} />;
  return (
    <button type="button" lang={language} onClick={props.onPlay} className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-2 text-left text-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span className="min-w-0 flex-1 font-medium">{guide.title[language]}</span>
      <span className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground"><Play aria-hidden className="size-4" />{GUIDE_TEXT.play[language]}</span>
    </button>
  );
}

function Playing({ guide, shown, arrived }: HowToCardProps & { guide: Guide }) {
  const [language] = useGuideLanguage(), { narrow, sharing, tools } = useGuideScreen(guide, arrived && shown.share), saw = useSawGuide(guide.id);
  // The button that was pressed is gone: the keyboard goes on from the guide.
  const section = useRef<HTMLElement>(null), pressed = useRef(!arrived);
  useEffect(() => { if (pressed.current) section.current?.focus({ preventScroll: true }); }, []);
  const [big, setBig] = useState<{ start?: number; from?: "whatIf" }>();
  // The guide may have changed since this was saved.
  const from = guide.whatIf && shown.path, steps = from ? guide.whatIf!.steps : guide.steps;
  const start = shown.step && steps[shown.step - 1] ? shown.step - 1 : undefined;
  return (
    <section ref={section} tabIndex={-1} lang={language} aria-label={guide.title[language]} data-how-to={guide.id} className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-sm focus:outline-none">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-4 py-2.5">
        <div className="min-w-0">
          <p className="font-semibold leading-snug">{guide.title[language]}</p>
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground"><Crumbs href={guide.page.href} screen={narrow ? "phone" : "computer"} /><OpenPage href={guide.page.href} language={language} variant="ghost" /></p>
        </div>
        <GuideTools {...tools} compact={narrow} />
      </div>
      <Walkthrough guide={guide} language={language} screen={tools.screen} waits={sharing} start={start} from={from} narrow={narrow} onExpand={(at, path) => setBig({ start: at, from: path })} onUse={saw} />
      {big ? <HowToDialog guide={guide.id} {...big} onUse={saw} onClose={() => setBig(undefined)} /> : null}
    </section>
  );
}
