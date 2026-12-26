import { Check, Copy, Download, FileImage, Link2, Printer, Send, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Guide, GuideLanguage, Say } from "convex/shared/guides/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { QrCode } from "@/components/ui/qr-code";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useIsMobile } from "@/hooks/use-mobile";
import { useCanShare } from "@/hooks/use-can-share";
import type { Words } from "@/guides/words";
import { cn } from "@/lib/utils";
import { useScreenWords } from "../GuideWords";
import { Paper, PAPER_CSS } from "./Paper";
import { drawPage } from "./pictures";
import { linkOf, shownLink } from "./share-text";

const TEXT = {
  title: { en: "Share this guide", th: "แชร์คู่มือนี้" }, about: { en: "Nobody needs Ask AI for this.", th: "ผู้รับไม่ต้องใช้ Ask AI" },
  link: { en: "Link", th: "ลิงก์" }, linkFor: { en: "For staff with a login. Always up to date.", th: "สำหรับพนักงานที่มีบัญชี เป็นฉบับล่าสุดเสมอ" },
  page: { en: "One page", th: "หน้าเดียว" }, pageFor: { en: "For anybody. All steps in one picture.", th: "ส่งให้ใครก็ได้ ทุกขั้นตอนอยู่ในรูปเดียว" },
  language: { en: "Language of the page", th: "ภาษาของหน้า" }, qr: { en: "QR code of this guide", th: "คิวอาร์โค้ดของคู่มือนี้" },
  copy: { en: "Copy link", th: "คัดลอกลิงก์" }, copied: { en: "Copied", th: "คัดลอกแล้ว" }, sendLink: { en: "Send link", th: "ส่งลิงก์" },
  sendPage: { en: "Send page", th: "ส่งหน้านี้" }, save: { en: "Save picture", th: "บันทึกรูป" }, saved: { en: "Saved", th: "บันทึกแล้ว" }, print: { en: "Print", th: "พิมพ์" },
  drawing: { en: "Making the page", th: "กำลังทำหน้า" }, failed: { en: "That didn’t work here. Try the other way.", th: "ทำไม่ได้ในเครื่องนี้ ลองอีกวิธี" },
} satisfies Record<string, Say>;

/** Two ways to give a guide to somebody: the live guide for people with a login, one page for everybody else. */
export default function ShareSheet({ guide, language: reader, onClose }: { guide: Guide; language: GuideLanguage; onClose: () => void }) {
  const [language, setLanguage] = useState<GuideLanguage>(reader), [done, setDone] = useState<"" | "copied" | "saved" | "failed">(""), timer = useRef(0);
  const words = useScreenWords(), canShare = useCanShare(), phone = useIsMobile(), page = usePage(guide, language), link = linkOf(guide);
  const t = (key: keyof typeof TEXT) => TEXT[key][reader];
  const say = (what: typeof done) => { setDone(what); clearTimeout(timer.current); timer.current = window.setTimeout(() => setDone(""), 2400); };
  useEffect(() => () => clearTimeout(timer.current), []);

  // Copying needs a secure page and may be refused, and an old browser has no clipboard at all.
  const copy = async () => { try { await navigator.clipboard.writeText(link); say("copied"); } catch { say("failed"); } };
  const send = (data: ShareData) => navigator.share(data).catch((problem: Error) => { if (problem.name !== "AbortError") say("failed"); });
  const save = () => { if (page.made) { Object.assign(document.createElement("a"), { href: page.made.url, download: page.made.file.name }).click(); say("saved"); } };
  const print = () => {
    // The title is the file's name when somebody prints to PDF.
    const before = document.title;
    document.title = guide.title[language];
    addEventListener("afterprint", () => { document.title = before; }, { once: true });
    window.print();
  };
  const files = page.made ? [page.made.file] : [], sends = phone && canShare && !!page.made && !!navigator.canShare?.({ files });

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent lang={reader} data-share className="gap-0 p-0 md:max-w-3xl">
        <div className="px-5 pb-4 pr-12 pt-5"><DialogTitle>{t("title")}</DialogTitle><DialogDescription className="mt-0.5">{t("about")}</DialogDescription></div>
        <div className="grid border-t border-border md:grid-cols-[17rem_minmax(0,1fr)]">
          <Way icon={Link2} name={t("link")} line={t("linkFor")} className="border-border max-md:border-b md:border-r">
            <div className="flex items-center gap-4 rounded-xl bg-muted p-4 md:flex-1 md:flex-col md:justify-center md:text-center">
              <QrCode value={link} label={t("qr")} className="size-20 shrink-0 md:size-36" />
              <p className="min-w-0 break-all text-sm text-muted-foreground">{shownLink(guide)}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {phone && canShare ? <Button onClick={() => void send({ text: guide.title[reader], url: link })}><Send aria-hidden className="size-4" />{t("sendLink")}</Button> : null}
              <Button variant={phone && canShare ? "outline" : "default"} onClick={() => void copy()}>{done === "copied" ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}{t(done === "copied" ? "copied" : "copy")}</Button>
            </div>
          </Way>
          <Way icon={FileImage} name={t("page")} line={t("pageFor")} side={
            <ToggleGroup variant="segmented" sizing="fit" value={language} onValueChange={setLanguage} aria-label={t("language")}><ToggleGroupItem value="en" aria-label="English">EN</ToggleGroupItem><ToggleGroupItem value="th" aria-label="ไทย">ไทย</ToggleGroupItem></ToggleGroup>
          }>
            <div tabIndex={0} role="group" aria-label={t("page")} className="h-[min(24rem,42dvh)] overflow-y-auto rounded-xl bg-muted p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {/* eslint-disable-next-line react-app/no-raw-img -- drawn in the browser just now. */}
              {page.made ? <img src={page.made.url} alt={guide.title[language]} className="mx-auto block w-full max-w-[26rem] rounded-lg border border-border shadow-sm" />
                : <p role={page.failed ? "alert" : undefined} className="grid h-full place-items-center text-center text-sm text-muted-foreground">{t(page.failed ? "failed" : "drawing")}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {sends ? <Button onClick={() => void send({ files })}><Send aria-hidden className="size-4" />{t("sendPage")}</Button> : null}
              <Button variant={sends ? "outline" : "default"} disabled={!page.made} onClick={save}>{done === "saved" ? <Check aria-hidden className="size-4" /> : <Download aria-hidden className="size-4" />}{t(done === "saved" ? "saved" : "save")}</Button>
              {phone ? null : <Button variant="outline" onClick={print}><Printer aria-hidden className="size-4" />{t("print")}</Button>}
            </div>
          </Way>
        </div>
        <p role="status" className={cn(done === "failed" ? "px-5 pb-4 text-sm text-destructive" : "sr-only")}>{done ? t(done) : ""}</p>
        {/* On paper the same steps are set as text, sharp and to the size of a sheet. */}
        <style>{PAPER_CSS}</style>
        <div className="hidden"><Paper guide={guide} language={language} words={words} className="guide-print" /></div>
      </DialogContent>
    </Dialog>
  );
}

function Way({ icon: Icon, name, line, side, className, children }: { icon: LucideIcon; name: string; line: string; side?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-label={name} className={cn("flex min-w-0 flex-col gap-3 p-4 md:p-5", className)}>
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground"><Icon aria-hidden className="size-5" /></span>
        <div className="min-w-0 flex-1"><h3 className="font-semibold leading-snug">{name}</h3><p className="text-pretty text-sm leading-snug text-muted-foreground">{line}</p></div>
        {side}
      </div>
      {children}
    </section>
  );
}

type Made = { file: File; url: string };
/** Pages already drawn: opening Share again, or going back to the other language, has nothing to wait for. */
const drawn = new Map<string, { words: Words; blob: Promise<Blob> }>();
function pageOf(key: string, guide: Guide, language: GuideLanguage, words: Words) {
  const kept = drawn.get(key);
  if (kept?.words === words) return kept.blob;
  const blob = drawPage(guide, language, words);
  drawn.set(key, { words, blob });
  // A drawing that failed (a picture did not load) is tried again next time.
  blob.catch(() => drawn.delete(key));
  return blob;
}
/** The page to send, drawn before the press: a phone only lets a share start straight from the tap. */
function usePage(guide: Guide, language: GuideLanguage): { made?: Made; failed?: true } {
  const words = useScreenWords(), key = `${guide.id} ${language}`;
  const [page, setPage] = useState<{ key: string; made?: Made; failed?: true }>({ key: "" });
  useEffect(() => {
    let stopped = false, url = "";
    pageOf(key, guide, language, words).then(
      (blob) => { if (!stopped) setPage({ key, made: { file: new File([blob], `${guide.id.replace(/\W/g, "-")}-${language}.jpg`, { type: "image/jpeg" }), url: url = URL.createObjectURL(blob) } }); },
      () => { if (!stopped) setPage({ key, failed: true }); },
    );
    return () => { stopped = true; if (url) URL.revokeObjectURL(url); };
  }, [key, guide, language, words]);
  return page.key === key ? page : {};
}
