import { CalendarPlus, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { stayCalendarFile } from "@/lib/calendar/ics";
import { resort } from "@/lib/data/resort-config";
import { formatDate, formatMoney } from "@/shared/format";
import { useLocale, useTranslations } from "use-intl";
import type { TripStay } from "./TripPage";

const directionsHref = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${resort.name}, ${resort.address}`)}`;

/**
 * The stay on My trip: villa, dates, times, reference, directions, calendar, and what is paid and owed.
 * Shared with later cards (W2b-1, W5b-1). View only: what is owed is shown, never collected here.
 */
export function TripStayCard({ view }: { view: TripStay }) {
  const t = useTranslations("Trip");
  const locale = useLocale();
  const upcoming = view.stage === "before" || view.stage === "during";

  function addToCalendar() {
    const times = t("calendarTimes", { checkIn: view.checkInLocal, checkOut: view.checkOutLocal });
    const text = stayCalendarFile({
      calendarId: view.calendarId, host: window.location.hostname, sequence: view.calendarSequence,
      checkIn: view.checkIn, checkInLocal: view.checkInLocal, checkOut: view.checkOut, checkOutLocal: view.checkOutLocal,
      summary: t("calendarSummary", { villa: view.propertyName }),
      location: `${resort.name}, ${resort.address}`,
      description: view.reference ? `${times}\n${t("reference", { reference: view.reference })}` : times,
    });
    // A local file: nothing leaves the browser, and the file holds no link.
    const url = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "my-stay.ics";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  return (
    <section aria-labelledby="trip-stay" data-testid="trip-stay" className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6">
      <h2 id="trip-stay" className="font-serif text-2xl font-semibold text-foreground">{view.propertyName}</h2>
      <p className="mt-1 text-sm font-medium text-foreground">
        {t("stayDates", { checkIn: formatDate(view.checkIn, { locale, style: "long" }), checkOut: formatDate(view.checkOut, { locale, style: "long" }) })}
      </p>
      <p className="text-sm text-muted-foreground">
        {t("stayNights", { nights: view.nights })} · {t("stayGuests", { guests: view.guests })}
      </p>
      <div className="mt-4 rounded-xl bg-muted px-3 py-2.5 text-sm">
        <dl className="grid grid-cols-2 gap-3">
          <div>
            <dt className="text-xs text-muted-foreground">{t("checkInLabel")}</dt>
            <dd className="font-semibold text-foreground">{t("fromTime", { time: view.checkInLocal })}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("checkOutLabel")}</dt>
            <dd className="font-semibold text-foreground">{t("byTime", { time: view.checkOutLocal })}</dd>
          </div>
        </dl>
        <p className="mt-2 text-xs text-muted-foreground">{t("resortTime")}</p>
      </div>
      {view.reference ? <p className="mt-3 text-xs text-muted-foreground">{t("reference", { reference: view.reference })}</p> : null}
      {upcoming ? (
        <div className="mt-4 grid grid-cols-1 gap-2 min-[360px]:grid-cols-2">
          <Button asChild variant="outline" className="min-h-11">
            <a href={directionsHref} target="_blank" rel="noopener noreferrer"><MapPin aria-hidden className="size-4" />{t("directions")}</a>
          </Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={addToCalendar}>
            <CalendarPlus aria-hidden className="size-4" />{t("addToCalendar")}
          </Button>
        </div>
      ) : null}
      <TripMoney view={view} />
    </section>
  );
}

function TripMoney({ view }: { view: TripStay }) {
  const t = useTranslations("Trip");
  const locale = useLocale();
  const { money, stage } = view;
  const show = (amount: number) => formatMoney(amount, money.currency, { locale });
  const row = (label: string, amount: number) => (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums text-foreground">{show(amount)}</dd>
    </div>
  );
  return (
    <div data-testid="trip-money" className="mt-5 border-t border-border pt-4 text-sm">
      <h3 className="font-semibold text-foreground">{t("paymentTitle")}</h3>
      <dl className="mt-2 space-y-1">
        {money.total !== null ? row(t("stayTotal"), money.total) : null}
        {row(t("paid"), money.paid)}
        {money.refunded > 0 ? row(t("refunded"), money.refunded) : null}
        {money.refunded > 0 ? row(t("netPaid"), money.net) : null}
      </dl>
      {money.owed > 0 ? (
        <div className="mt-3 rounded-xl bg-gold/10 px-3 py-2.5">
          <p className="flex items-baseline justify-between gap-3 font-semibold text-foreground">
            <span>{t("toPay")}</span><span data-testid="trip-owed" className="tabular-nums">{show(money.owed)}</span>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{view.awaitingPayment ? t("awaitingPayment") : t("owedHelp")}</p>
        </div>
      ) : stage !== "cancelled" && money.total !== null ? (
        <p className="mt-3 font-semibold text-foreground">{t("paidInFull")}</p>
      ) : null}
      {money.refundPending > 0 ? <p className="mt-2 text-foreground">{t("refundPending", { amount: show(money.refundPending) })}</p> : null}
      {stage === "cancelled" ? (
        <p className="mt-2 text-muted-foreground">{money.paid === 0 && money.refunded === 0 ? t("cancelledNoPayment") : t("cancelledRefundHelp")}</p>
      ) : null}
    </div>
  );
}
