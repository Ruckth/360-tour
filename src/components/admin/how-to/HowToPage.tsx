import { ArrowLeft, Settings2 } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { guideById } from "convex/shared/guides";
import type { Guide } from "convex/shared/guides/types";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button, ButtonLink } from "@/components/ui/button";
import { GUIDE_TEXT, useGuideLanguage } from "./guide-text";
import { GuideTools, useGuideScreen } from "./GuidePanel";
import { Crumbs, OpenPage, useMayOpen } from "./GuideWords";
import { late } from "./Late";
import { useSawGuide, type GuideUse } from "./use-saw-guide";
import { Walkthrough } from "./Walkthrough";

const HowToDialog = late(() => import("./HowToDialog"));
const TEXT = {
  off: { en: "How-to guides are switched off.", th: "ปิดคู่มือการใช้งานอยู่" },
  gone: { en: "This guide isn’t here any more.", th: "ไม่มีคู่มือนี้แล้ว" },
  closed: { en: "Your login doesn’t open this page. You can still watch and practise.", th: "บัญชีของคุณเปิดหน้านี้ไม่ได้ แต่ยังดูและฝึกได้" },
};

/** A guide at its own address, for a link somebody was sent. */
export function HowToPage({ id }: { id: string }) {
  const { howTo } = useStaffAccess(), [language] = useGuideLanguage(), guide = guideById(id);
  if (howTo && guide) return <Page guide={guide} />;
  return (
    <div lang={language} className="mx-auto grid w-full max-w-3xl justify-items-start gap-4 px-4 py-8 sm:px-6">
      <p className="text-lg font-semibold">{TEXT[howTo ? "gone" : "off"][language]}</p>
      {howTo ? <ButtonLink href="/admin/how-to" variant="outline">{GUIDE_TEXT.others[language]}</ButtonLink> : null}
    </div>
  );
}

function Page({ guide }: { guide: Guide }) {
  const [language] = useGuideLanguage(), { narrow, sharing, tools } = useGuideScreen(guide), saw = useSawGuide(guide.id);
  const [big, setBig] = useState<{ start?: number; from?: "whatIf" }>(), mayOpen = useMayOpen()(guide.page.href), { capabilities } = useStaffAccess();
  // On a phone the picture, its sentence and Next fit one screen together, once the heading makes room.
  const card = useRef<HTMLDivElement>(null), begun = useRef(false), [options, setOptions] = useState(false);
  const use = useCallback((seen: GuideUse) => {
    saw(seen);
    if (narrow && !begun.current) card.current?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    begun.current = true;
  }, [saw, narrow]);
  const about = (
    <>
      <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground"><Crumbs href={guide.page.href} /><OpenPage href={guide.page.href} language={language} /></p>
      {guide.who ? <p className="text-sm text-muted-foreground">{GUIDE_TEXT.who[language]} {guide.who[language]}</p> : null}
    </>
  );
  return (
    <div lang={language} className="mx-auto grid w-full max-w-6xl gap-4 px-4 py-4 sm:px-6 sm:py-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ButtonLink href="/admin/how-to" size="sm" variant="ghost" className="-ml-2"><ArrowLeft aria-hidden className="size-4" />{GUIDE_TEXT.others[language]}</ButtonLink>
        {narrow ? (
          // One button on a phone, so the player comes first; it names what is behind it for either reader.
          <Button size="sm" variant="ghost" className="min-h-11" aria-expanded={options} onClick={() => setOptions(!options)}>
            <Settings2 aria-hidden className="size-4" />{language === "en" ? "ไทย" : "EN"} · {GUIDE_TEXT.share[language]}
          </Button>
        ) : null}
      </div>
      {narrow && options ? <GuideTools {...tools} /> : null}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h2 className="text-2xl font-semibold leading-tight">{guide.title[language]}</h2>
          {narrow ? null : about}
          {mayOpen ? null : <p className="text-sm text-muted-foreground">{TEXT.closed[language]}</p>}
        </div>
        {narrow ? null : <GuideTools {...tools} />}
      </div>
      <div ref={card} className="scroll-mt-2 overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <Walkthrough guide={guide} language={language} screen={tools.screen} narrow={narrow} waits={sharing} onExpand={(start, from) => setBig({ start, from })} onUse={use} />
      </div>
      {narrow ? <div>{about}</div> : null}
      {capabilities.manageTeam ? <Counts guide={guide} /> : null}
      {big ? <HowToDialog guide={guide.id} start={big.start} from={big.from} onUse={saw} onClose={() => setBig(undefined)} /> : null}
    </div>
  );
}

/** For the owner: whether the guide works for people, and where they stop. */
function Counts({ guide }: { guide: Guide }) {
  const use = useQuery(api.settings.howTo.recent, { guide: guide.id });
  if (!use?.opened) return null;
  const stuck = use.stuckAt.flatMap((times, step) => (times ? [`step ${step + 1} (${times})`] : []));
  return (
    <p lang="en" className="text-sm text-muted-foreground">
      Last 30 days: opened {use.opened}, watched to the end {use.finished}, helped {use.helped}, not yet {use.notYet}{stuck.length ? `. Stuck at ${stuck.join(", ")}` : ""}. Only you see this.
    </p>
  );
}
