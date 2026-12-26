import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { GUIDES } from "convex/shared/guides";
import type { Guide, GuideLanguage } from "convex/shared/guides/types";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import Link from "@/platform/link";
import { warmFrame } from "./frame-files";
import { GUIDE_TEXT, useGuideLanguage } from "./guide-text";
import { Crumbs, useMayOpen } from "./GuideWords";

const TEXT = {
  title: { en: "How-to guides", th: "คู่มือการใช้งาน" },
  line: { en: "Watch it on the real screen, then try it. Nothing you do here is saved.", th: "ดูจากหน้าจอจริง แล้วลองทำเอง สิ่งที่ทำในนี้ไม่ถูกบันทึก" },
  search: { en: "Search guides", th: "ค้นหาคู่มือ" }, none: { en: "No guide for that yet.", th: "ยังไม่มีคู่มือเรื่องนี้" },
  empty: { en: "There are no guides for the pages your login opens yet.", th: "ยังไม่มีคู่มือสำหรับหน้าที่บัญชีของคุณเปิดได้" }, off: { en: "How-to guides are switched off.", th: "ปิดคู่มือการใช้งานอยู่" },
  asked: { en: "Asked for, no guide yet", th: "มีคนถามหา แต่ยังไม่มีคู่มือ" }, askedLine: { en: "From questions to Ask AI. Only you see this, without names.", th: "จากคำถามใน Ask AI เห็นได้เฉพาะคุณ และไม่มีชื่อผู้ถาม" },
};
const found = (guide: Guide, query: string) => {
  const text = [guide.title.en, guide.title.th, ...guide.topics, guide.words, guide.page.href, ...guide.steps.flatMap((step) => [step.do.en, step.do.th])].join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
};

/** Every guide for the pages this person may open. */
export function HowToList() {
  const { howTo, capabilities } = useStaffAccess(), [language, setLanguage] = useGuideLanguage(), [query, setQuery] = useState(""), mayOpen = useMayOpen();
  const mine = Object.values<Guide>(GUIDES).filter((guide) => mayOpen(guide.page.href)), shown = mine.filter((guide) => found(guide, query.trim()));
  // Somebody here is about to open one.
  useEffect(() => { if (howTo) warmFrame(); }, [howTo]);
  if (!howTo) return <p lang={language} className="mx-auto w-full max-w-3xl px-4 py-8 text-lg font-semibold sm:px-6">{TEXT.off[language]}</p>;
  return (
    <div lang={language} className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-4 sm:px-6 sm:py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><h2 className="text-2xl font-semibold leading-tight">{TEXT.title[language]}</h2><p className="mt-1 text-sm text-muted-foreground">{TEXT.line[language]}</p></div>
        <ToggleGroup variant="segmented" sizing="fit" value={language} onValueChange={setLanguage} aria-label={GUIDE_TEXT.language[language]}><ToggleGroupItem value="en" aria-label="English">EN</ToggleGroupItem><ToggleGroupItem value="th" aria-label="ไทย">ไทย</ToggleGroupItem></ToggleGroup>
      </div>
      {mine.length ? (
        <div role="search" className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={TEXT.search[language]} placeholder={TEXT.search[language]} className="h-11 pl-9" />
        </div>
      ) : <p className="text-sm text-muted-foreground">{TEXT.empty[language]}</p>}
      <ul className="grid gap-2">
        {shown.map((guide) => (
          <li key={guide.id}>
            <Link href={`/admin/how-to/${guide.id}`} onPointerEnter={({ pointerType }) => { if (pointerType === "mouse") warmFrame(guide.id); }} className="grid gap-1 rounded-xl border border-border bg-card px-4 py-3 transition-colors hover:border-foreground/30 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="font-semibold">{guide.title[language]}</span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground"><Crumbs href={guide.page.href} /><span>{guide.steps.length} {language === "th" ? "ขั้นตอน" : guide.steps.length === 1 ? "step" : "steps"}</span></span>
            </Link>
          </li>
        ))}
      </ul>
      <p role="status" className={shown.length || !mine.length ? "sr-only" : "text-sm text-muted-foreground"}>{shown.length || !query.trim() ? "" : TEXT.none[language]}</p>
      {capabilities.manageTeam ? <Missing language={language} /> : null}
    </div>
  );
}

/** For the owner: which guide to make next. */
function Missing({ language }: { language: GuideLanguage }) {
  const topics = useQuery(api.settings.howTo.missing, {});
  if (!topics?.length) return null;
  return (
    <section aria-labelledby="how-to-missing" className="mt-4 border-t border-border pt-4">
      <h3 id="how-to-missing" className="font-semibold">{TEXT.asked[language]}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{TEXT.askedLine[language]}</p>
      <ul className="mt-2 grid gap-1 text-sm">
        {topics.map(({ topic, times }) => <li key={topic} className="flex flex-wrap items-baseline gap-x-2"><span lang="en" className="first-letter:uppercase">{topic}</span>{times > 1 ? <span className="tabular-nums text-muted-foreground">×{times}</span> : null}</li>)}
      </ul>
    </section>
  );
}
