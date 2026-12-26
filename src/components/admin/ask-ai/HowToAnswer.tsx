import { NO_GUIDE, type HowToShown } from "convex/shared/staffAssistant";
import { useEffect, useState, type ComponentType } from "react";
import { warmFrame } from "@/components/admin/how-to/frame-files";
import { PHONE_CARD, useGuideLanguage } from "@/components/admin/how-to/guide-text";
import { Crumbs, OpenPage, useMayOpen } from "@/components/admin/how-to/GuideWords";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

export type HowToCardProps = {
  shown: HowToShown;
  /** One guide plays at a time: the newest as it arrives, or the one somebody pressed. The others wait behind their titles. */
  plays: boolean;
  /** It plays because it just came, so what was asked for with it (Share) opens too. */
  arrived: boolean;
  onPlay: () => void;
};
let loaded: ComponentType<HowToCardProps> | undefined;
/** The player and the guides come with the first guide somebody is shown: the page itself carries this file only. */
const load = () => import("./HowToCard").then(({ default: Card }) => (loaded = Card));

/** While Ask AI thinks: the answer may be a guide, which then plays at once. Kept by the browser, so it is fetched once. */
export const warmGuide = () => { void load().catch(() => undefined); warmFrame(); };

const TEXT = {
  failed: { en: "The guide didn’t load. Check the connection, then reload the page. This chat stays.", th: "โหลดคู่มือไม่สำเร็จ ตรวจสอบอินเทอร์เน็ตแล้วโหลดหน้าใหม่ แชทนี้ยังอยู่" },
  reload: { en: "Reload page", th: "โหลดหน้าใหม่" },
};

/** What show_how_to put under its answer: a guide that plays, or the page where the job is done. */
export function HowToAnswer(props: HowToCardProps) {
  const { guide, page } = props.shown;
  return guide === NO_GUIDE ? (page ? <Page href={page} /> : null) : <Guide {...props} />;
}

function Page({ href }: { href: string }) {
  const [language] = useGuideLanguage(), mayOpen = useMayOpen(), phone = useIsMobile();
  // A page that has left the menu since: the answer stands alone.
  if (!mayOpen(href)) return null;
  return (
    <div lang={language} data-how-to-page="" className="flex w-full max-w-md flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card py-2 pl-4 pr-2 text-sm">
      <Crumbs href={href} screen={phone ? "phone" : "computer"} /><OpenPage href={href} language={language} className="max-sm:h-10" />
    </div>
  );
}

function Guide(props: HowToCardProps) {
  const [language] = useGuideLanguage(), [ready, setReady] = useState(() => loaded && { Card: loaded }), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (ready) return;
    let here = true;
    load().then((Card) => { if (here) setReady({ Card }); }, () => { if (here) setFailed(true); });
    return () => { here = false; };
  }, [ready]);
  if (ready) return <ready.Card {...props} />;
  if (!failed) return <Room big={props.plays} />;
  return (
    <div lang={language} className="grid justify-items-start gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm">
      <p role="alert">{TEXT.failed[language]}</p>
      {/* Trying again without a reload can't work: a browser keeps a failed download for the life of the page. */}
      <Button type="button" size="sm" variant="outline" className="max-sm:h-10" onClick={() => window.location.reload()}>{TEXT.reload[language]}</Button>
    </div>
  );
}

/** Holds the card's room while its code loads, so the chat does not jump: the same frame, and about the same words. */
function Room({ big }: { big: boolean }) {
  const narrow = useIsMobile();
  if (!big) return <div aria-hidden className="h-14 rounded-xl border border-border bg-card" />;
  return (
    <div aria-hidden data-how-to-room="" className="rounded-2xl border border-border bg-card motion-safe:animate-pulse">
      <div className={cn("border-b border-border", narrow ? "h-32" : "h-20")} />
      <div className="grid justify-items-center bg-muted p-2 sm:p-3"><div className={cn("w-full bg-background", narrow ? `aspect-[390/680] ${PHONE_CARD} rounded-[1.6rem]` : "aspect-[1280/760] rounded-lg")} /></div>
      <div className={narrow ? "h-[18.75rem]" : "h-60"} />
    </div>
  );
}
