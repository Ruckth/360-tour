import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { LoadingBlock } from "@/components/account/AccountParts";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ContactSheet, type ContactFrame } from "@/components/ui/contact-sheet";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { partnerLocaleOf } from "./partner-locale";
import { COPIED_MS } from "./LinkBuilder";

type Picked = ContactFrame & { number: number };

/** The resort's photos cleared for partners, with captions in their language. */
export function PortalMediaKit() {
  const t = useTranslations("Partners");
  const m = useTranslations("Partners.mediaKit");
  const language = partnerLocaleOf(useLocale().slice(0, 2));
  const kit = useQuery(api.marketing.portal.mediaKit, {});
  // Browsers block all but the first of several popups or downloads at once, so Download lists the
  // picked photos, each with its own link the partner opens (the photo's own URL; nothing passes here).
  const [picked, setPicked] = useState<Picked[] | null>(null);
  if (kit === undefined) return <LoadingBlock label={t("shell.loading")} />;
  if (!kit.enabled) {
    return (
      <section className="grid gap-3">
        <PaneHeader level="page" title={<span id="partner-page-title">{m("title")}</span>} badge={<StatusBadge tone="muted" label={m("off")} />} description={m("offBody")} />
      </section>
    );
  }
  const frames: ContactFrame[] = kit.items.map((item) => ({ id: item.id, src: item.url, alt: item.alt }));
  const numberOf = new Map(frames.map((frame, index) => [frame.id, index + 1]));
  const captions = kit.items.flatMap((item, index) => {
    const text = item.caption[language] ?? item.caption.en ?? item.caption.th ?? item.caption.zh;
    return text ? [{ id: item.id, number: index + 1, text }] : [];
  });
  return (
    <section className="grid content-start gap-4">
      <PaneHeader
        level="page"
        title={<span id="partner-page-title">{m("title")}</span>}
        badge={<StatusBadge tone="success" label={m("cleared")} />}
        description={m("count", { count: kit.items.length })}
      />
      {frames.length ? (
        <ContactSheet
          frames={frames}
          onDownload={(chosen) => setPicked(chosen.map((frame) => ({ ...frame, number: numberOf.get(frame.id) ?? 0 })))}
          copy={{
            hint: m("hint"),
            loupe: m("loupe"),
            tally: (picked, struck) => m("tally", { picked, struck }),
            clear: m("clear"),
            action: (picked) => m("action", { count: picked }),
            done: m("done"),
            frame: (number, alt, mark) => mark === "pick" ? m("framePicked", { number, alt }) : mark === "strike" ? m("frameStruck", { number, alt }) : m("frame", { number, alt }),
            strip: (number) => m("strip", { number }),
          }}
        />
      ) : <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{m("empty")}</p>}
      {captions.length ? (
        <section aria-labelledby="partner-captions-title" className="grid gap-1.5">
          <h2 id="partner-captions-title" className="text-sm font-semibold">{m("captions")}</h2>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {captions.map((caption) => <CaptionRow key={caption.id} {...caption} />)}
          </ul>
        </section>
      ) : null}
      <p className="text-xs text-muted-foreground">{m("credit", { brand: t("shell.brand") })}</p>
      <Sheet open={picked !== null} onOpenChange={(open) => { if (!open) setPicked(null); }}>
        <SheetContent side="bottom" header={<SheetTitle>{m("pickedTitle", { count: picked?.length ?? 0 })}</SheetTitle>} className="mx-auto max-w-lg">
          <div className="grid gap-2 pb-2" data-testid="partner-kit-picked">
            <p className="text-xs text-muted-foreground">{m("pickedHint")}</p>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {picked?.map((frame) => (
                <li key={frame.id} className="flex items-center gap-3 px-3 py-2">
                  <span aria-hidden="true" className="size-10 shrink-0 rounded bg-muted bg-cover bg-center" style={{ backgroundImage: `url(${JSON.stringify(frame.src)})` }} />
                  <p className="min-w-0 flex-1 text-sm">
                    <span className="tabular-nums text-muted-foreground">{frame.number}</span> {frame.alt}
                  </p>
                  <a
                    href={frame.src}
                    target="_blank"
                    rel="noopener noreferrer"
                    download=""
                    aria-label={m("openPhoto", { number: frame.number, alt: frame.alt })}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    <ExternalLink className="size-3.5" aria-hidden="true" />{m("open")}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </SheetContent>
      </Sheet>
    </section>
  );
}

function CaptionRow({ number, text }: { number: number; text: string }) {
  const m = useTranslations("Partners.mediaKit");
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      setCopied(false);
    }
  }
  return (
    <li className="flex items-start gap-3 px-3 py-2">
      <span className="w-5 shrink-0 pt-0.5 text-xs tabular-nums text-muted-foreground">{number}</span>
      <p className="min-w-0 flex-1 text-sm">{text}</p>
      <Button size="sm" variant="ghost" aria-label={m("copyCaption", { number })} onClick={() => void copy()}>
        {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
      </Button>
    </li>
  );
}
