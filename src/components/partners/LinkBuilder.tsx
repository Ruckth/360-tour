import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import type { PortalDestination, PortalLanguage } from "convex/shared/partnerPortal";
import { Check, Copy, Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { LoadingBlock } from "@/components/account/AccountParts";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { downloadQrCode, QrCode } from "@/components/ui/qr-code";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { absoluteUrl, useRatesLine } from "./portal-format";

/** How long "Copied" stays before the button reads Copy again. */
export const COPIED_MS = 1600;

/**
 * A link per destination and page language. Each choice the resort allows makes
 * (or finds) the partner's own link on the server; the link, its QR code and the PNG follow the choice.
 */
export function LinkBuilder({ language: preferred }: { language: PortalLanguage }) {
  const t = useTranslations("Partners.links");
  const ratesLine = useRatesLine();
  const data = useQuery(api.marketing.portal.links, {});
  const ensure = useMutation(api.marketing.portal.ensureLink);
  const [destination, setDestination] = useState<PortalDestination>("stays");
  const [language, setLanguage] = useState<PortalLanguage>(preferred);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  // The choice (and try) whose link couldn't be made; a new choice or Try again clears it.
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Only what the resort allows: a choice it turned off falls back to the first one left.
  const dest = data && !data.destinations.includes(destination) ? data.destinations[0] : destination;
  const lang = data && !data.languages.includes(language) ? data.languages[0] : language;
  const link = data?.links.find((row) => row.destination === dest && row.language === lang);
  // A paused link counts as missing: ensureLink opens it again while the partner is active.
  const missing = data !== undefined && dest !== undefined && lang !== undefined && (!link || !link.active);
  const key = `${dest}:${lang}:${attempt}`;
  const failed = failedKey === key;

  useEffect(() => {
    if (!missing || !dest || !lang) return;
    let live = true;
    ensure({ destination: dest, language: lang }).catch(() => {
      if (live) setFailedKey(key);
    });
    return () => { live = false; };
  }, [missing, dest, lang, ensure, key]);

  function choose(next: () => void) {
    next();
    setCopied("idle");
  }
  const url = link ? absoluteUrl(link.path) : null;
  const shown = url?.replace(/^https?:\/\//, "") ?? "";

  async function copy() {
    if (!url) return;
    let ok = true;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      ok = false;
    }
    setCopied(ok ? "copied" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied("idle"), COPIED_MS);
  }

  if (data === undefined) return <LoadingBlock label={t("making")} />;
  const order = data.order.map((claimant, index) => `${index + 1}. ${t(`claimants.${claimant}`)}`).join(", ");
  const rates = ratesLine(data.rates);
  return (
    <section aria-labelledby="partner-links-title" className="grid content-start gap-4" data-testid="partner-link-builder">
      <PaneHeader
        title={<span id="partner-links-title">{t("title")}</span>}
        description={(
          <span className="inline-flex flex-wrap items-center gap-1">
            {t("description", { rates: rates || "—", days: data.clickDays })}
            <InfoTip label={t("infoLabel")}>{t("info", { days: data.clickDays, order })}</InfoTip>
          </span>
        )}
      />
      <div className="grid gap-5 sm:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] sm:divide-x sm:divide-border">
        <div className="grid content-start gap-3.5 sm:pe-5">
          <div className="grid gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">{t("destination")}</span>
            <ToggleGroup variant="segmented" aria-label={t("destination")} value={dest} onValueChange={(next) => choose(() => setDestination(next))}>
              {data.destinations.map((option) => <ToggleGroupItem key={option} value={option}>{t(`destinations.${option}`)}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
          <div className="grid gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">{t("language")}</span>
            <ToggleGroup variant="segmented" tone="subtle" aria-label={t("language")} value={lang} onValueChange={(next) => choose(() => setLanguage(next))}>
              {data.languages.map((option) => <ToggleGroupItem key={option} value={option} lang={option === "zh" ? "zh-CN" : option}>{t(`languages.${option}`)}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
          <div className="grid gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">{t("yourLink")}</span>
            {url ? (
              <div className="flex items-center gap-2 rounded-md border border-border bg-background py-1 pe-1 ps-3">
                <span className="min-w-0 flex-1 break-all font-mono text-xs font-semibold" data-testid="partner-link-url">{shown}</span>
                <Button size="sm" variant={copied === "copied" ? "default" : "outline"} className="gap-1.5" onClick={() => void copy()}>
                  {copied === "copied" ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                  {copied === "copied" ? t("copied") : t("copy")}
                </Button>
              </div>
            ) : failed ? (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="text-sm text-destructive">{t("failed")}</p>
                <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>{t("retry")}</Button>
              </div>
            ) : <p role="status" className="text-sm text-muted-foreground">{t("making")}</p>}
            <span role="status" className="text-xs text-destructive empty:hidden">{copied === "failed" ? t("copyFailed") : ""}</span>
            {link && !link.active ? <p className="text-xs text-destructive">{t("paused")}</p> : null}
            <span className="text-xs text-muted-foreground">
              {t("orCode")} <b className="font-mono text-foreground">{data.code}</b>
              {link && link.opens > 0 ? <> · {t("opens", { count: link.opens })}</> : null}
            </span>
          </div>
        </div>
        <div className="grid content-start justify-items-center gap-2.5 sm:ps-5">
          {url ? <QrCode value={url} label={t("qrLabel", { link: shown })} className="size-40" /> : <div className="size-40 rounded-lg bg-muted" aria-hidden="true" />}
          <p className="max-w-[230px] text-center text-xs text-muted-foreground">{t("qrHint")}</p>
          <Button variant="outline" size="sm" disabled={!url} onClick={() => url && void downloadQrCode(url, `${data.code.toLowerCase()}-${dest}-${lang}`).catch(() => undefined)}>
            <Download className="size-3.5" aria-hidden="true" />{t("download")}
          </Button>
        </div>
      </div>
    </section>
  );
}
