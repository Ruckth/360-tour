import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Download, Images } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { ItemList, ItemRow, LoadingBlock, Notice, SectionTitle } from "@/components/account/AccountParts";
import { ContactAppBrandIcon } from "@/components/chat/ContactAppBrandIcon";
import { Button, ButtonLink } from "@/components/ui/button";
import { NotificationStack } from "@/components/ui/notification-stack";
import { downloadQrCode, QrCode } from "@/components/ui/qr-code";
import { StatStrip } from "@/components/ui/stat";
import Image from "@/platform/image";
import { LinkBuilder } from "./LinkBuilder";
import { partnerLocaleOf } from "./partner-locale";
import { absoluteUrl, baht, useRatesLine, useServiceText, useShortDate } from "./portal-format";

type Home = FunctionReturnType<typeof api.marketing.portal.home>;

/** When this browser last opened Home, for "Since your last visit". Only a time is kept. */
const SEEN_KEY = "partnerHomeSeenAt";
function readSeen(): number | null {
  try {
    const value = Number(localStorage.getItem(SEEN_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}
function writeSeen(at: number) {
  try {
    localStorage.setItem(SEEN_KEY, String(at));
  } catch {
    // Storage blocked: every visit shows the latest events.
  }
}

/**
 * The partner's QR pass and code, money by stage, what happened since
 * the last visit, and the link builder (beside the pass on wide screens, below it on phones).
 */
export function PortalHome() {
  const t = useTranslations("Partners");
  // The last visit is read once and recorded once, when Home first shows; the server picks what's newer.
  const [seen] = useState(readSeen);
  useEffect(() => writeSeen(Date.now()), []);
  const home = useQuery(api.marketing.portal.home, seen === null ? {} : { since: seen });
  const locale = partnerLocaleOf(useLocale().slice(0, 2));
  if (home === undefined) return <LoadingBlock label={t("shell.loading")} />;
  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] md:items-start">
      <QrPass home={home} />
      <div className="grid min-w-0 content-start gap-6">
        {home.programme ? null : <Notice>{t("home.programmeOff")}</Notice>}
        {home.newTerms ? (
          <Notice tone="warn">
            <span className="flex flex-wrap items-center justify-between gap-2" data-testid="partner-new-terms">
              <span className="min-w-0">{t("home.newTerms")}</span>
              <ButtonLink size="sm" variant="outline" href="/partners/settings">{t("home.readTerms")}</ButtonLink>
            </span>
          </Notice>
        ) : null}
        <Money home={home} />
        <SinceLastVisit home={home} />
        {home.mediaKit ? (
          <ItemList label={t("shell.mediaKit")}>
            <ItemRow
              href="/partners/media-kit"
              media={<Images className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
              title={t("shell.mediaKit")}
              detail={t("shell.mediaKitDetail")}
            />
          </ItemList>
        ) : null}
        <LinkBuilder language={locale} />
      </div>
    </div>
  );
}

/** The QR is the one standalone object here, so it alone sits on a card. */
function QrPass({ home }: { home: Home }) {
  const t = useTranslations("Partners");
  const ratesLine = useRatesLine();
  const [saveFailed, setSaveFailed] = useState(false);
  const url = home.canonicalPath ? absoluteUrl(home.canonicalPath) : null;
  const rates = ratesLine(home.rates);
  const share = url ? `https://line.me/R/share?text=${encodeURIComponent(t("home.shareText", { brand: t("shell.brand"), link: url }))}` as const : null;

  async function save() {
    if (!url) return;
    setSaveFailed(false);
    try {
      await downloadQrCode(url, `${home.code.toLowerCase()}-qr`);
    } catch {
      setSaveFailed(true);
    }
  }

  return (
    <section aria-labelledby="partner-page-title" className="grid justify-items-center gap-3 rounded-xl border border-border bg-card p-4" data-testid="partner-qr-pass">
      <div className="grid w-full gap-0.5">
        <h1 id="partner-page-title" className="text-[15px] font-semibold">{t("home.greeting", { name: home.name })}</h1>
        <p className="text-xs font-semibold text-gold-text">{rates ? t("home.rates", { rates }) : t("home.noRates")}</p>
      </div>
      {url ? (
        <QrCode value={url} label={t("home.qrLabel", { link: url.replace(/^https?:\/\//, "") })} className="size-52" />
      ) : (
        <div className="grid size-52 place-items-center rounded-lg bg-muted p-4 text-center text-sm text-muted-foreground">{t("home.noLink")}</div>
      )}
      <div className="text-center">
        <p className="font-mono text-lg font-bold tracking-[0.2em]" data-testid="partner-code">{home.code}</p>
        <p className="text-xs text-muted-foreground">{t("home.codeHint")}</p>
      </div>
      {url && !home.linkActive ? <Notice tone="warn">{t("home.linkNotLive")}</Notice> : null}
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="sm" variant="outline" disabled={!url} onClick={() => void save()}>
          <Download className="size-4" aria-hidden="true" />{t("home.saveImage")}
        </Button>
        {share ? (
          <ButtonLink size="sm" variant="outline" href={share} target="_blank" rel="noopener noreferrer">
            <ContactAppBrandIcon app="line" />{t("home.shareLine")}
          </ButtonLink>
        ) : null}
      </div>
      {saveFailed ? <p role="alert" className="text-xs text-destructive">{t("home.saveFailed")}</p> : null}
      <p className="flex items-center gap-1.5 text-center text-[11.5px] text-muted-foreground">
        <Image src="/favicon.svg" alt="" width={14} height={14} className="size-3.5 shrink-0 rounded-sm" />
        {t("home.clickWindow", { days: home.clickDays })}
      </p>
    </section>
  );
}

function Money({ home }: { home: Home }) {
  const t = useTranslations("Partners.home");
  return (
    <section aria-labelledby="partner-money-title" className="grid gap-2">
      <SectionTitle id="partner-money-title">{t("moneyTitle")}</SectionTitle>
      <StatStrip items={[
        { label: t("onHold"), value: baht(home.stages.onHold), info: t("onHoldInfo"), infoLabel: t("onHold") },
        { label: t("payable"), value: baht(home.stages.payable), info: t("payableInfo"), infoLabel: t("payable") },
        ...(home.stages.checking ? [{ label: t("checking"), value: baht(home.stages.checking), info: t("checkingInfo"), infoLabel: t("checking") }] : []),
        { label: t("bookedAhead"), value: baht(home.stages.bookedAhead), info: t("bookedAheadInfo"), infoLabel: t("bookedAhead") },
        { label: t("paidThisYear"), value: baht(home.stages.paidThisYear), info: t("paidThisYearInfo"), infoLabel: t("paidThisYear") },
      ]} />
      {home.partial ? <p className="text-xs text-muted-foreground">{t("partial")}</p> : null}
    </section>
  );
}

/** Events newer than this browser's last visit (the server picks them; without dates, by month). */
function SinceLastVisit({ home }: { home: Home }) {
  const t = useTranslations("Partners.home");
  const serviceText = useServiceText();
  const date = useShortDate();
  const items = home.recent.map((event) => ({
    id: event.id,
    title: serviceText(event.service),
    body: `${t(`events.${event.kind}`)}${event.amount ? ` · +${baht(event.amount)}` : ""}`,
    time: event.at === null ? undefined : date(event.at),
    icon: <Image src="/favicon.svg" alt="" width={28} height={28} className="size-7 rounded-md" />,
  }));
  if (!items.length) return null;
  return (
    <section aria-labelledby="partner-since-title" className="grid gap-2">
      <SectionTitle id="partner-since-title">{t("since")}</SectionTitle>
      <NotificationStack
        items={items}
        label={t("since")}
        copy={{ showAll: (count) => t("showAll", { count }), showLess: t("showLess"), dismiss: (title) => t("dismiss", { title }) }}
      />
    </section>
  );
}
