import { api } from "convex/_generated/api";
import { usePaginatedQuery, useQuery } from "convex/react";
import { ChevronLeft, MessageCircle } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { accountBookingHref, accountHref, backSection } from "@/lib/account/account-links";
import { formatDate, formatMoney, formatNumber } from "@/shared/format";
import { useLocale, useTranslations } from "use-intl";
import Link from "@/platform/link";
import { useSearchParams } from "@/platform/navigation";
import { AccountGate } from "./AccountGate";
import { useAccountFrom } from "./AccountShell";
import { ItemList, ItemRow, LoadingBlock, Notice, PageTitle, SectionBoundary, SectionTitle, StatusLabel } from "./AccountParts";
import { BookingRowItem, bookingWhen } from "./booking-display";
import type { BookingDetail } from "./account-types";
import { GuestBookingActions } from "./GuestBookingActions";
import { useResortToday } from "./useResortToday";

export function AccountBookings() {
  return <AccountGate>{() => <SectionBoundary><BookingsBody /></SectionBoundary>}</AccountGate>;
}

function BookingsBody() {
  const t = useTranslations("Account");
  const locale = useLocale();
  const from = useAccountFrom();
  const today = useResortToday();
  const list = useQuery(api.pos.guestAccount.bookings, { today });
  const [history, setHistory] = useState(false);
  return (
    <div data-testid="account-bookings">
      <PageTitle>{t("bookingsTitle")}</PageTitle>
      {list === undefined ? <LoadingBlock label={t("loading")} /> : list === null ? <Notice role="alert">{t("loadFailed")}</Notice> : (
        <div className="grid max-w-2xl gap-8">
          {list.more && (
            <Button variant="outline" className="min-h-11 justify-self-start" onClick={() => setHistory(open => !open)}>
              {t(history ? "backTo.bookings" : "bookingsMore")}
            </Button>
          )}
          {history && list.more ? <BookingHistory /> : <>
          <section aria-labelledby="bk-current">
            <SectionTitle
              id="bk-current"
              extra={<Link href={localizeHref("/booking", locale)} className="text-sm font-semibold text-primary hover:underline">{t("bookAnother")}</Link>}
            >
              {t("nowAndUpcoming")}
            </SectionTitle>
            {list.current.length ? (
              <ItemList>{list.current.map((row) => <BookingRowItem key={row.key} row={row} from={from} />)}</ItemList>
            ) : <p className="py-2 text-sm text-muted-foreground">{t("nothingAhead")}</p>}
          </section>
          <section aria-labelledby="bk-past">
            <SectionTitle id="bk-past">{t("pastAndCancelled")}</SectionTitle>
            {list.past.length ? (
              <ItemList>{list.past.map((row) => <BookingRowItem key={row.key} row={row} from={from} />)}</ItemList>
            ) : <p className="py-2 text-sm text-muted-foreground">{t("noPastBookings")}</p>}
          </section>
          </>}
        </div>
      )}
    </div>
  );
}

function BookingHistory() {
  const t = useTranslations("Account");
  const nav = useTranslations("Nav");
  const from = useAccountFrom();
  const [kind, setKind] = useState<"stay" | "service">("stay");
  const { results, status, loadMore } = usePaginatedQuery(api.pos.guestAccount.bookingHistory, { kind }, { initialNumItems: 25 });
  return (
    <section aria-label={t("bookingsMore")} className="grid gap-3">
      <div className="flex gap-2" role="group" aria-label={t("bookingsTitle")}>
        {(["stay", "service"] as const).map(value => (
          <Button key={value} variant={kind === value ? "default" : "outline"} className="min-h-11" aria-pressed={kind === value} onClick={() => setKind(value)}>
            {nav(value === "stay" ? "villas" : "services")}
          </Button>
        ))}
      </div>
      {status === "LoadingFirstPage" ? <LoadingBlock label={t("loading")} /> : results.length ? (
        <ItemList>{results.map(row => <BookingRowItem key={row.key} row={row} from={from} />)}</ItemList>
      ) : <p>{t("noBookingsOfKind")}</p>}
      {(status === "CanLoadMore" || status === "LoadingMore") && (
        <Button variant="outline" className="min-h-11 justify-self-start" disabled={status === "LoadingMore"} onClick={() => loadMore(25)}>
          {t(status === "LoadingMore" ? "loading" : "loadOlder")}
        </Button>
      )}
    </section>
  );
}

export function AccountBookingDetail({ bookingKey }: { bookingKey: string }) {
  return <AccountGate>{() => <SectionBoundary resetKey={bookingKey}><DetailBody bookingKey={bookingKey} /></SectionBoundary>}</AccountGate>;
}

function DetailBody({ bookingKey }: { bookingKey: string }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const from = useAccountFrom();
  const back = backSection(useSearchParams().get("back"));
  const booking = useQuery(api.pos.guestAccount.booking, { key: bookingKey });
  const backLink = (
    <Link href={accountHref(back, locale, from)} className="mb-3 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary hover:underline" data-testid="booking-back">
      <ChevronLeft className="size-4" aria-hidden="true" />
      {t(`backTo.${back}`)}
    </Link>
  );
  if (booking === undefined) return <>{backLink}<LoadingBlock label={t("loading")} /></>;
  if (booking === null) {
    return (
      <div className="grid max-w-xl gap-3" data-testid="booking-not-found">
        {backLink}
        <PageTitle>{t("bookingNotFoundTitle")}</PageTitle>
        <p className="text-sm text-muted-foreground">{t("bookingNotFoundBody")}</p>
      </div>
    );
  }
  return <DetailView booking={booking} backLink={backLink} />;
}

function DetailView({ booking, backLink }: { booking: BookingDetail; backLink: ReactNode }) {
  const t = useTranslations("Account");
  const policyT = useTranslations("GuestPolicy");
  const tripT = useTranslations("Trip");
  const locale = useLocale();
  const from = useAccountFrom();
  const { row } = booking;
  const money: typeof booking.money & { paidOn?: string } = booking.money;
  const money$ = (satang: number) => formatMoney(satang, money.currency, { locale });
  const active = row.status === "upcoming" || row.status === "in_house" || row.status === "in_progress" || row.status === "pending_payment";
  const chat = localizeHref("/chat", locale);

  return (
    <article className="grid max-w-2xl gap-7" data-testid="account-booking-detail" aria-labelledby="booking-title">
      <div>
        {backLink}
        <header className="grid gap-2">
          <StatusLabel status={row.status} />
          <h1 id="booking-title" className="font-serif text-3xl font-semibold text-foreground">{row.title}</h1>
          <p className="text-sm text-muted-foreground">
            {[bookingWhen(row, locale),
              booking.nights ? t("nights", { count: booking.nights }) : null,
              row.guests ? t("guestsCount", { count: row.guests }) : null].filter(Boolean).join(" · ")}
          </p>
          {row.reference ? <p className="text-sm text-foreground">{t("reference", { reference: row.reference })}</p> : null}
        </header>
      </div>

      {row.status === "pending_payment" ? <Notice tone="warn">{t("pendingPaymentNote")}</Notice> : null}

      <section aria-labelledby="bd-money">
        <SectionTitle id="bd-money">{t("payment")}</SectionTitle>
        {money.paidOn ? <p className="mb-2 text-sm font-medium text-foreground">{tripT("paidOnSite", { site: money.paidOn })}</p> : null}
        <dl className={money.paidOn && money.total === 0 && money.paid === 0 ? "hidden" : "grid"}>
          <MoneyRow label={t("total")} value={money$(money.total)} />
          <MoneyRow label={t("paid")} value={money$(money.paid)} />
          {money.refunded > 0 ? <MoneyRow label={t("refunded")} value={money$(money.refunded)} /> : null}
          <MoneyRow label={t("owed")} value={money$(money.owed)} strong testId="booking-owed" />
        </dl>
        {money.owed > 0 ? <p className="mt-2 text-sm text-foreground">{t("owedNote")}</p> : null}
      </section>

      {booking.services.length ? (
        <section aria-labelledby="bd-services">
          <SectionTitle id="bd-services">{t("servicesInStay")}</SectionTitle>
          <ItemList>{booking.services.map((row) => <BookingRowItem key={row.key} row={row} from={from} />)}</ItemList>
        </section>
      ) : null}
      {booking.stayKey ? (
        <ItemList><ItemRow href={accountBookingHref(booking.stayKey, locale, from)} title={t("partOfStay")} /></ItemList>
      ) : null}

      <section aria-labelledby="bd-points">
        <SectionTitle id="bd-points">{t("points")}</SectionTitle>
        {booking.points.length ? (
          <ItemList>
            {booking.points.map((entry) => (
              <ItemRow
                key={entry.key}
                title={`${t(`pointsKind.${entry.kind}`)} · ${entry.label}`}
                detail={formatDate(entry.businessDate, { locale })}
                value={<span className={entry.points > 0 ? "text-emerald-700 dark:text-emerald-300" : undefined}>{signed(entry.points, locale)}</span>}
              />
            ))}
          </ItemList>
        ) : (
          <p className="py-2 text-sm text-muted-foreground">{active ? t("pointsAfterCheckout") : t("noPointsForBooking")}</p>
        )}
        <Link href={accountHref("points", locale, from)} className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">{t("myPoints")}</Link>
      </section>

      <section aria-labelledby="bd-policy">
        <SectionTitle id="bd-policy">{t("changesAndCancellation")}</SectionTitle>
        {booking.cancellationPolicy ? (
          <p className="whitespace-pre-line py-2 text-sm leading-relaxed text-foreground" data-testid="booking-policy">{booking.cancellationPolicy}</p>
        ) : <p className="py-2 text-sm text-muted-foreground">{booking.cancellationPolicy === "" ? policyT("pay.noPolicySet") : t("policyNotRecorded")}</p>}
      </section>

      <GuestBookingActions bookingKey={row.key} />

      <section aria-labelledby="bd-help">
        <SectionTitle id="bd-help">{t("needHelp")}</SectionTitle>
        <p className="py-2 text-sm text-foreground">{t("questionsByConcierge")}</p>
        <div className="flex flex-wrap gap-3">
          <Button asChild className="min-h-11">
            <Link href={chat}><MessageCircle className="size-4" aria-hidden="true" />{t("messageConcierge")}</Link>
          </Button>
          {row.kind === "stay" && !active ? (
            <Button asChild variant="outline" className="min-h-11"><Link href={localizeHref("/booking", locale)}>{t("bookAgain")}</Link></Button>
          ) : null}
          {row.status === "in_house" ? (
            <Button asChild variant="outline" className="min-h-11"><Link href={localizeHref("/experiences", locale)}>{t("addExperience")}</Link></Button>
          ) : null}
        </div>
      </section>
    </article>
  );
}

function MoneyRow({ label, value, strong, testId }: { label: string; value: string; strong?: boolean; testId?: string }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 border-t border-border first:border-t-0">
      <dt className={strong ? "font-bold text-foreground" : "text-sm text-muted-foreground"}>{label}</dt>
      <dd className={strong ? "font-bold tabular-nums text-foreground" : "text-sm tabular-nums text-foreground"} data-testid={testId}>{value}</dd>
    </div>
  );
}

export function signed(points: number, locale: string) {
  return `${points > 0 ? "+" : points < 0 ? "−" : ""}${formatNumber(Math.abs(points), { locale })}`;
}
