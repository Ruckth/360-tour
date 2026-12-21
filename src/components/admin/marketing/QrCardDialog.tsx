import { Download, Printer, Send } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { Callout, CopyButton, CouponChip } from "./MarketingBits";
import { COUPON_STATE, couponState, generatedTerms, offerExpiry, offerHeadline, qrDirectPercent, shortUrl } from "./marketing-format";
import { QR_CARD_FORMATS, buildQrCard, documentFonts, drawQrCard, qrCardSvg, type QrCardContent, type QrCardFormat } from "./qr-card";
import type { CouponRow, LinkRow, MarketingProperty } from "./types";
import { errorText } from "@/shared/format/errors";

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // Revoking synchronously can cancel the download in some browsers.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const PRINT_PAGE: Record<QrCardFormat, { page: string; svg: string }> = {
  // A6 prints at its real size, edge to edge; the posts fit the page with a margin.
  a6: { page: "size: 105mm 148mm; margin: 0", svg: "width: 105mm; height: 148mm" },
  square: { page: "margin: 12mm", svg: "width: 100%; max-width: 180mm; height: auto" },
  story: { page: "margin: 12mm", svg: "height: 250mm; width: auto; max-width: 100%" },
};

/**
 * Prints the card on its own: the page is hidden for print and only the card is shown. The sheet
 * goes away after printing (or at the next print).
 */
function printQrCard(svg: string, format: QrCardFormat) {
  document.querySelectorAll("[data-qr-print]").forEach((node) => node.remove());
  const style = document.createElement("style");
  style.dataset.qrPrint = "";
  style.textContent = `@media screen { .qr-print-sheet { display: none !important } }
@media print {
  @page { ${PRINT_PAGE[format].page} }
  body > *:not(.qr-print-sheet) { display: none !important }
  .qr-print-sheet { display: flex; justify-content: center; }
  .qr-print-sheet svg { display: block; ${PRINT_PAGE[format].svg} }
}`;
  const sheet = document.createElement("div");
  sheet.className = "qr-print-sheet";
  sheet.dataset.qrPrint = format;
  // Built from escaped text by qrCardSvg, never from raw HTML.
  sheet.innerHTML = svg; // nosemgrep: raw-html-sink -- qrCardSvg escapes every text node
  document.head.append(style);
  document.body.append(sheet);
  const cleanup = () => {
    style.remove();
    sheet.remove();
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.print();
}

/** What the card says: the live coupon's offer, else the direct-booking offer. */
function qrCardContent({
  link,
  coupon,
  couponLive,
  origin,
  brand,
  directPercent,
}: {
  link: Pick<LinkRow, "shortUrlPath">;
  coupon?: Pick<CouponRow, "code" | "rules">;
  couponLive: boolean;
  origin: string;
  brand: string;
  directPercent: number;
}): QrCardContent {
  const url = shortUrl(origin, link.shortUrlPath);
  const base = { url: url.full, displayUrl: url.display, brand, place: "Book direct on our website" };
  if (coupon && couponLive) {
    const { head, sub } = offerHeadline(coupon.rules.benefit, coupon.rules.scope, coupon.rules.eligibleKinds);
    return {
      ...base,
      eyebrow: "Direct booking offer",
      head,
      sub,
      code: coupon.code,
      terms: coupon.rules.terms?.trim() || generatedTerms(coupon.rules),
      expiry: offerExpiry(coupon.rules),
    };
  }
  return directPercent > 0
    ? {
        ...base,
        eyebrow: "Book direct",
        head: `Save ${directPercent}%`,
        sub: "on villa stays, no code needed",
        terms: `${directPercent}% off accommodation booked on our website · Subject to availability`,
        expiry: "Direct-booking offer",
      }
    : { ...base, eyebrow: "Book direct", head: "Book direct", sub: "Our villas, best on our website", terms: "Subject to availability", expiry: "Scan to book" };
}

export function QrCardDialog({
  link,
  coupons,
  properties,
  origin,
  brand,
  today,
  onClose,
  onCloseAutoFocus,
  onPublish,
}: {
  link: LinkRow | null;
  coupons: CouponRow[];
  properties: MarketingProperty[];
  origin: string;
  brand: string;
  today: string;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  /** Publishes a draft link from the card, so it can be downloaded. */
  onPublish?: (link: LinkRow) => void;
}) {
  return (
    <Dialog open={link !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-w-5xl flex-col gap-0 overflow-hidden p-0" onCloseAutoFocus={onCloseAutoFocus}>
        {link ? <QrCardBody link={link} coupons={coupons} properties={properties} origin={origin} brand={brand} today={today} onPublish={onPublish} /> : null}
      </DialogContent>
    </Dialog>
  );
}

export function QrCardBody({
  link,
  coupons,
  properties,
  origin,
  brand,
  today,
  onPublish,
}: {
  link: LinkRow;
  coupons: CouponRow[];
  properties: MarketingProperty[];
  origin: string;
  brand: string;
  today: string;
  onPublish?: (link: LinkRow) => void;
}) {
  const [format, setFormat] = useState<QrCardFormat>("square");
  const [busy, setBusy] = useState<"png" | "svg" | null>(null);
  const [error, setError] = useState("");
  const coupon = coupons.find((item) => item._id === link.couponId);
  const state = coupon ? couponState(coupon, today) : null;
  // The destination villa's own percent, or what every public villa gives (see qrDirectPercent).
  const directPercent = qrDirectPercent(link.destination, properties);
  // A draft isn't resolved yet: scanning it shows "page not found", so it can't be downloaded.
  const draft = link.status === "draft";
  // Effective coupon state includes the shop W12a switch: when off, the card shows the direct offer.
  const content = qrCardContent({ link, coupon, couponLive: state === "active", origin, brand, directPercent });
  const spec = buildQrCard(content, format);
  const svg = qrCardSvg(spec);
  const info = QR_CARD_FORMATS[format];
  const filename = `${link.slug.replace(/[^a-z0-9-]+/gi, "-")}-qr-${info.file}`;

  async function savePng() {
    setBusy("png");
    setError("");
    try {
      await document.fonts?.ready;
      const canvas = drawQrCard(spec, documentFonts());
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Couldn’t make the PNG.");
      download(blob, `${filename}.png`);
    } catch (err) {
      setError(errorText(err, "Couldn’t make the PNG."));
    } finally {
      setBusy(null);
    }
  }

  function saveSvg() {
    setError("");
    download(new Blob([qrCardSvg(spec, { standalone: true })], { type: "image/svg+xml" }), `${filename}.svg`);
  }

  const portrait = format !== "square";
  return (
    <>
      <DialogHeader className="border-b border-border px-5 py-4 pe-12 sm:px-6">
        <DialogTitle>QR offer card</DialogTitle>
        <DialogDescription>
          <span className="font-mono text-foreground">{link.shortUrlPath}</span> · {link.name}
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid gap-5 p-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
          <div className="grid justify-items-center gap-3 rounded-xl border border-border bg-muted/50 p-4 sm:p-6">
            {/* nosemgrep: raw-html-sink -- qrCardSvg escapes every text node */}
            <div
              className={cn("overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-black/10 [&_svg]:block [&_svg]:h-auto [&_svg]:w-full", portrait ? "w-full max-w-[22rem]" : "w-full max-w-[32rem]")}
              // Built from escaped text by qrCardSvg, never from raw HTML.
              dangerouslySetInnerHTML={{ __html: svg }}
            />
            <p className="text-center text-xs text-muted-foreground">
              {info.size} · {info.use}
            </p>
          </div>

          <div className="grid content-start gap-5">
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-sm font-medium leading-none text-foreground">Format</legend>
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-background p-1">
                {(Object.keys(QR_CARD_FORMATS) as QrCardFormat[]).map((key) => (
                  <label
                    key={key}
                    className="flex min-h-12 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-md px-2 py-1.5 text-center text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground has-[:checked]:bg-primary has-[:checked]:text-primary-foreground has-[:checked]:shadow-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                  >
                    <input type="radio" name="qr-format" value={key} checked={format === key} onChange={() => setFormat(key)} className="sr-only" />
                    <span>{QR_CARD_FORMATS[key].label}</span>
                    <span className="font-normal">{key === "a6" ? "105×148 mm" : `${QR_CARD_FORMATS[key].width}×${QR_CARD_FORMATS[key].height}`}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <dl className="grid gap-3 text-sm">
              <div className="grid gap-1">
                <dt className="text-xs text-muted-foreground">QR opens</dt>
                <dd className="flex items-start gap-1">
                  <span className="min-w-0 flex-1 break-all pt-1.5 font-mono text-foreground">{content.url}</span>
                  <CopyButton text={content.url} label={`Copy ${content.url}`} className="-my-0.5 shrink-0" />
                </dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-xs text-muted-foreground">Code on the card</dt>
                <dd>
                  {content.code ? (
                    <span className="flex items-center gap-1">
                      <CouponChip code={content.code} />
                      <CopyButton text={content.code} label={`Copy code ${content.code}`} className="shrink-0" />
                    </span>
                  ) : (
                    <span className="text-muted-foreground">None, the direct offer needs no code</span>
                  )}
                </dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-xs text-muted-foreground">Terms</dt>
                <dd className="text-muted-foreground">{content.terms}</dd>
              </div>
            </dl>

            {draft ? (
              <Callout
                tone="warning"
                title="Publish to download."
                action={
                  onPublish ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => onPublish(link)}>
                      <Send aria-hidden className="size-4" />
                      Publish
                    </Button>
                  ) : null
                }
              />
            ) : link.status === "paused" || link.status === "archived" ? (
              <Callout tone="warning" title={`This link is ${link.status}`}>
                Scanning it opens {link.destination.kind === "home" ? "the home page" : "the page"} without the offer.
              </Callout>
            ) : coupon && state !== "active" && state ? (
              <Callout tone="warning" title={`${coupon.code} is ${COUPON_STATE[state].label.toLowerCase()}`}>
                The card shows the direct offer instead. Attach a live coupon to advertise a different saving.
              </Callout>
            ) : null}

          </div>
        </div>
      </div>
      {/* Outside the scroller, so Print is on screen on a phone without scrolling past the card. */}
      <div className="grid gap-2 border-t border-border bg-card px-5 py-3 sm:px-6" data-testid="qr-card-footer">
        {error ? (
          <p role="alert" className="text-sm font-medium text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <p className="me-auto hidden text-xs text-muted-foreground sm:block">PNG for posts, SVG for print shops</p>
          <Button type="button" variant="outline" title="For posts" onClick={() => void savePng()} disabled={busy !== null || draft} className="max-sm:flex-1">
            {busy === "png" ? <Spinner label="Making PNG" className="text-current" /> : <Download aria-hidden className="size-4" />}
            PNG
          </Button>
          <Button type="button" variant="outline" title="For print shops" onClick={saveSvg} disabled={busy !== null || draft} className="max-sm:flex-1">
            <Download aria-hidden className="size-4" />
            SVG
          </Button>
          <Button type="button" onClick={() => printQrCard(svg, format)} disabled={busy !== null || draft} className="max-sm:flex-[2] sm:min-w-32">
            <Printer aria-hidden className="size-4" />
            Print
          </Button>
        </div>
      </div>
    </>
  );
}
