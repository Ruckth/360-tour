import type { Guide, GuideLanguage } from "convex/shared/guides/types";
import { QrCode } from "@/components/ui/qr-code";
import { plain, type Words } from "@/guides/words";
import { printOnlyCss } from "@/lib/print-only-css";
import { cn } from "@/lib/utils";
import { madeOn } from "./pictures";
import { goTo, linkOf } from "./share-text";
import { shotsOf } from "./shots";

/** One A4 page: every step with its picture, what to do if it goes differently, and a code to the live guide. */
export function Paper({ guide, language, words, className }: { guide: Guide; language: GuideLanguage; words: Words; className?: string }) {
  const shots = shotsOf(guide), first = shots.find(Boolean), portrait = !!first && first.h > first.w, th = language === "th";
  return (
    <article lang={language} className={cn("w-[718px] bg-white p-9 text-left text-[#1d2433]", className)}>
      <header className="flex items-start justify-between gap-6 border-b-2 border-[#1d2433] pb-4">
        <div className="min-w-0">
          <h2 className="text-[27px] font-bold leading-tight">{guide.title[language]}</h2>
          <p className="mt-1.5 text-[13px]">{th ? "ไปที่" : "Go to"} <b>{goTo(guide, language, words)}</b></p>
          <p className="mt-0.5 text-[12px] text-[#5d6472]">{th ? "ภาพเป็นข้อมูลตัวอย่าง" : "Pictures show sample data"} · {madeOn(guide, language)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          <p className="w-24 text-right text-[11px] leading-snug">{th ? "สแกนเพื่อดูฉบับล่าสุด" : "Scan for the newest version"}</p>
          <QrCode value={linkOf(guide)} label={th ? "คิวอาร์โค้ดของคู่มือนี้" : "QR code of this guide"} className="size-[84px]" />
        </div>
      </header>
      <ol className={cn("mt-5 grid gap-x-5 gap-y-5", portrait ? "grid-cols-3" : "grid-cols-2")}>
        {guide.steps.map((step, i) => {
          const shot = shots[i];
          return (
            <li key={step.id} className="break-inside-avoid">
              <p className={cn("flex gap-2 text-[13.5px] font-semibold leading-snug", portrait ? "min-h-[4.2em]" : "min-h-[2.9em]")}>
                <span data-number className="grid size-[22px] shrink-0 place-items-center rounded-full bg-[#1d2433] text-[12px] text-white">{i + 1}</span>
                <span className="pt-px">{plain(step.do[language], step, words)}</span>
              </p>
              {/* eslint-disable-next-line react-app/no-raw-img -- a small file of the app's own, printed at one size. */}
              {shot ? <img src={shot.src} alt="" width={shot.w} height={shot.h} className="mt-2 h-auto w-full rounded-lg border border-[#d9d5cb] object-cover" style={{ aspectRatio: portrait ? "39/48" : `${shot.w}/${shot.h}`, objectPosition: `50% ${Math.round(shot.at * 100)}%` }} /> : null}
            </li>
          );
        })}
        {guide.whatIf ? (
          <li className="break-inside-avoid self-start rounded-lg bg-[#f3f0e8] p-3.5 text-[13px] leading-snug">
            <b className="block text-[14px]">{guide.whatIf.ask[language]}</b>
            <ol className="mt-2 grid gap-2">{guide.whatIf.steps.map((step) => <li key={step.id}>{plain(step.do[language], step, words)}{step.why && !guide.steps.some(({ why }) => why === step.why) ? <span className="mt-0.5 block text-[#5d6472]">{plain(step.why[language], step, words)}</span> : null}</li>)}</ol>
          </li>
        ) : null}
      </ol>
    </article>
  );
}

export const PAPER_CSS = printOnlyCss(".guide-print", {
  page: "size: A4 portrait; margin: 9mm;",
  box: "width: 100% !important; padding: 0 !important; zoom: 1 !important; transform: none !important;",
  // The dialogs around it are centred with `translate`, which the shared print rules leave on.
  extra: "body *:has(.guide-print) { translate: none !important; scale: none !important; inset: auto !important; } .guide-print, .guide-print * { print-color-adjust: exact; -webkit-print-color-adjust: exact; } .guide-print [data-number] { color: #fff !important; }",
});
