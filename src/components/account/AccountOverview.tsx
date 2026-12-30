import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { CalendarDays, ChevronRight } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { accountBookingHref, accountHref } from "@/lib/account/account-links";
import { daysBetween } from "@/lib/account/account-format";
import { useAskAlongside, type AskEarly } from "@/shared/convex/kept-queries";
import { formatDate, formatMoney, formatNumber } from "@/shared/format";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "use-intl";
import Link from "@/platform/link";
import { AccountGate } from "./AccountGate";
import { AccountInviteTile } from "./AccountInviteTile";
import { useAccountFrom } from "./AccountShell";
import { ItemList, ItemRow, LoadingBlock, Notice, SectionBoundary, SectionTitle } from "./AccountParts";
import { PassCard } from "./PassCard";
import { BookingRowItem, bookingWhen } from "./booking-display";
import type { OpenBills, Overview, PointsSummary } from "./account-types";
import { walletCards } from "./AccountWallet";
import { useResortToday } from "./useResortToday";

export function AccountOverview() {
  const today = useResortToday();
  // Beside the account itself. To a sign-in without a guest record the server answers nothing.
  useAskAlongside(useCallback((ask: AskEarly) => {
    ask(api.pos.guestAccount.overview, { today });
    ask(api.pos.guestAccount.bills, { today });
    ask(api.pos.guestAccount.wallet, { today });
    ask(api.marketing.invites.myFriends, {});
  }, [today]));
  return <AccountGate>{() => <SectionBoundary><OverviewBody /></SectionBoundary>}</AccountGate>;
}

/** Points are shown when the programme is on, or when an earlier balance is still held. */
const showsPoints = (points: PointsSummary) => points.program === "on" || points.balance > 0;

function OverviewBody() {
  const t = useTranslations("Account");
  const locale = useLocale();
  const from = useAccountFrom();
  const today = useResortToday();
  const overview = useQuery(api.pos.guestAccount.overview, { today });
  if (overview === undefined) return <LoadingBlock lines={5} label={t("loading")} />;
  if (overview === null) return <Notice role="alert">{t("loadFailed")}</Notice>;

  const { bookings } = overview;
  const nextDate = bookings.next ? formatDate(bookings.next.from, { locale, year: false }) : null;
  return (
    <div className="grid gap-8" data-testid="account-overview">
      <section aria-labelledby="account-name" className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(300px,400px)] md:items-end md:gap-x-12">
        <div className="max-md:sr-only md:grid md:gap-1 md:pb-4">
          <h1 id="account-name" className="font-serif text-3xl font-semibold leading-tight text-foreground md:text-5xl">{overview.name}</h1>
          <p className="text-sm text-muted-foreground">
            {[t("guestSince", { date: formatDate(overview.guestSince, { locale, style: "monthYear" }) }),
              overview.membership ? t("memberUntil", { date: formatDate(overview.membership.endsOn, { locale }) }) : null].filter(Boolean).join(" · ")}
          </p>
        </div>
        <div className="mx-auto w-full max-w-[400px] md:row-span-2 md:mx-0">
          <GuestPass overview={overview} today={today} />
          {overview.membershipUnknown ? <p className="mt-2 text-xs text-muted-foreground">{t("membershipUnknown")}</p> : null}
        </div>
        <div className="border-t border-border md:max-w-md">
          <Link
            href={accountHref("bookings", locale, from)}
            className="group flex min-h-13 items-center gap-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            data-testid="overview-bookings"
          >
            <CalendarDays className="size-5 shrink-0 text-gold-text" aria-hidden="true" />
            <span className="text-sm font-bold text-foreground">
              <b className="mr-1 text-xl tabular-nums">{bookings.active}{bookings.more ? "+" : ""}</b>
              {t("activeBookings", { count: bookings.active })}
            </span>
            <span className="ml-auto text-sm text-muted-foreground">
              {nextDate ? t("nextOn", { date: nextDate }) : bookings.current ? t("status.in_house") : t("noneAhead")}
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </Link>
        </div>
      </section>

      <div className="grid gap-8 md:grid-cols-[minmax(0,1fr)_minmax(260px,340px)] md:gap-12">
        <div className="grid content-start gap-8">
          {bookings.current ? (
            <section aria-labelledby="ov-current">
              <SectionTitle id="ov-current">{t("yourStay")}</SectionTitle>
              <ItemList>
                <ItemRow
                  href={accountBookingHref(bookings.current.key, locale, from)}
                  title={<span className="font-serif text-xl">{bookings.current.title}</span>}
                  detail={bookingWhen(bookings.current, locale)}
                />
                <ItemRow href={localizeHref("/experiences", locale)} title={t("addExperience")} detail={t("addExperienceDetail")} />
              </ItemList>
            </section>
          ) : null}
          <SectionBoundary><OverviewBills today={today} /></SectionBoundary>
          <section aria-labelledby="ov-next">
            <SectionTitle id="ov-next">{t("comingUp")}</SectionTitle>
            {bookings.next ? (
              <ItemList><BookingRowItem row={bookings.next} from={from} /></ItemList>
            ) : (
              <div className="grid gap-3 py-2">
                <p className="text-sm text-muted-foreground">{t("nothingAhead")}</p>
                <Button asChild className="min-h-11 justify-self-start"><Link href={localizeHref("/booking", locale)}>{t("bookStay")}</Link></Button>
              </div>
            )}
          </section>
        </div>
        <div className="grid content-start gap-8">
          <section aria-labelledby="ov-wallet">
            <SectionTitle id="ov-wallet" extra={<Link className="text-sm font-semibold text-primary hover:underline" href={accountHref("wallet", locale, from)}>{t("openWallet")}</Link>}>
              {t("sections.wallet")}
            </SectionTitle>
            <SectionBoundary><WalletSummary today={today} /></SectionBoundary>
          </section>
          <SectionBoundary><AccountInviteTile /></SectionBoundary>

        </div>
      </div>
    </div>
  );
}

/**
 * The guest's pass: name, points and their expiry on the front (one tap to the history),
 * membership or earning terms on the reverse.
 */
function GuestPass({ overview, today }: { overview: Overview; today: string }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const from = useAccountFrom();
  const [flipped, setFlipped] = useState(false);
  const { points, membership } = overview;
  const expiryDays = points.expiresOn ? daysBetween(today, points.expiresOn) : null;
  const expiry = points.expiresOn && points.balance > 0
    ? t("pointsExpireOn", { date: formatDate(points.expiresOn, { locale }) })
    : null;
  const pointsLabel = [t("pointsBalance", { points: formatNumber(points.balance, { locale }) }), expiry, t("pointsHistory")].filter(Boolean).join(". ");

  const front = (
    <>
      <span className="grid pr-24 font-serif text-[clamp(17px,6.4cqw,24px)] font-semibold leading-tight tracking-wide">
        {membership ? membership.name : t("guestCard")}
      </span>
      <span className="flex items-end justify-between gap-3">
        <span className="grid min-w-0 gap-0.5">
          <span className="text-[clamp(10px,3cqw,11px)] font-bold uppercase tracking-[0.18em] text-[#f2dca8]">{membership ? t("member") : t("guest")}</span>
          <span className="truncate font-serif text-[clamp(16px,6cqw,22px)] font-semibold">{overview.name}</span>
        </span>
        {showsPoints(points) ? (
          <Link
            href={accountHref("points", locale, from)}
            aria-label={pointsLabel}
            data-testid="pass-points"
            className="relative grid min-h-11 shrink-0 justify-items-end rounded-lg text-right leading-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#fffaf0]"
          >
            <b className="text-[clamp(22px,9cqw,34px)] font-semibold tabular-nums tracking-tight">{formatNumber(points.balance, { locale })}</b>
            <small className="mt-1 text-[clamp(10px,3cqw,11px)] font-bold uppercase tracking-[0.14em]">{t("points")}</small>
            <span className={cn(
              "mt-1.5 inline-flex items-center gap-0.5 rounded-full bg-[#09121e]/70 py-0.5 pl-2 pr-1 text-[clamp(10px,3.4cqw,12px)] font-semibold",
              expiryDays !== null && expiryDays <= 30 && points.balance > 0 ? "text-[#ffd98a]" : "text-[#fffaf0]",
            )}>
              {expiry ?? t("pointsHistory")}
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </span>
          </Link>
        ) : null}
      </span>
    </>
  );
  const back = (
    <>
      <span className="pr-24 font-serif text-[clamp(16px,5.6cqw,21px)] font-semibold">{membership ? membership.name : t("guestCard")}</span>
      <dl className="grid gap-1.5 text-[clamp(11px,3.6cqw,13px)]">
        {membership ? (
          <>
            <PassFact label={t("validUntil")} value={formatDate(membership.endsOn, { locale })} />
            <PassFact label={t("memberDiscount")} value={t("percentOff", { percent: membership.discountPercent / 100 })} />
          </>
        ) : null}
        <PassFact label={t("guestSinceLabel")} value={formatDate(overview.guestSince, { locale, style: "monthYear" })} />
        {points.program === "on" && points.earnRule ? (
          <PassFact label={t("earnLabel")} value={t("earnRule", { points: points.earnRule.points, amount: formatMoney(points.earnRule.perAmount, points.earnRule.currency, { locale }) })} />
        ) : null}
      </dl>
    </>
  );
  return (
    <PassCard
      id="overview-pass"
      label={membership ? membership.name : t("guestCard")}
      tone="member"
      front={front}
      back={back}
      flipped={flipped}
      onFlippedChange={setFlipped}
      labels={{ flip: t("flip"), unflip: t("unflip"), showingFront: t("showingFront"), showingBack: t("showingBack") }}
    />
  );
}

function PassFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 border-t border-white/25 pt-1.5 first:border-t-0">
      <dt className="text-[#f2dca8]">{label}</dt>
      <dd className="text-right font-semibold">{value}</dd>
    </div>
  );
}

function OverviewBills({ today }: { today: string }) {
  const t = useTranslations("Account");
  const bills = useQuery(api.pos.guestAccount.bills, { today });
  if (bills === undefined) return <LoadingBlock lines={2} label={t("loading")} />;
  if (bills === null) return <Notice role="alert">{t("loadFailed")}</Notice>;
  return <VillaAccount bills={bills} />;
}

function WalletSummary({ today }: { today: string }) {
  const t = useTranslations("Account");
  const wallet = useQuery(api.pos.guestAccount.wallet, { today });
  if (wallet === undefined) return <LoadingBlock lines={1} label={t("loading")} />;
  if (wallet === null) return <Notice role="alert">{t("loadFailed")}</Notice>;
  const { cards } = walletCards(wallet);
  const usable = cards.flatMap((card) => (card.kind !== "membership" && card.item.state === "active" ? [card.item] : []));
  const soon = usable.filter((item) => item.expiringSoon).length;
  return (
    <>
      {usable.length > 0 || (!wallet.partial && !cards.length) ? (
        <p className="py-2 text-sm text-foreground" data-testid="overview-wallet">
          {usable.length === 0 ? t("walletEmpty") : t("walletCount", { count: usable.length })}
          {soon > 0 ? <b className="ml-1 text-amber-800 dark:text-amber-300">{t("walletExpiringSoon", { count: soon })}</b> : null}
        </p>
      ) : null}
      {wallet.partial ? <Notice tone="warn">{t("walletPartial")}</Notice> : null}
    </>
  );
}

/** Open bills per currency. Amounts in different currencies are listed, never added. */
export function VillaAccount({ bills }: { bills: OpenBills }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  if (bills.bills.length === 0) {
    return (
      <section aria-labelledby="ov-bills">
        <SectionTitle id="ov-bills">{t("villaAccount")}</SectionTitle>
        <p className="py-2 text-sm text-muted-foreground">{t("billsNone")}</p>
      </section>
    );
  }
  return (
    <section aria-labelledby="ov-bills" data-testid="villa-account">
      <SectionTitle id="ov-bills">{t("villaAccount")}</SectionTitle>
      <ItemList>
        {bills.bills.map((bill) => (
          <ItemRow
            key={bill.key}
            title={bill.title}
            detail={t(`billState.${bill.state}`)}
            value={bill.due === null ? t("amountToConfirm") : formatMoney(bill.due, bill.currency, { locale })}
          />
        ))}
        {bills.totals.map((total) => (
          <ItemRow
            key={total.currency}
            className="font-bold"
            title={<b>{t("toSettle")}</b>}
            detail={t("billCount", { count: total.count })}
            value={<b data-testid={`bills-total-${total.currency}`}>{formatMoney(total.due, total.currency, { locale })}</b>}
          />
        ))}
      </ItemList>
      {bills.totals.length > 1 ? <p className="mt-1 text-xs text-muted-foreground">{t("billsCurrencies")}</p> : null}
      {bills.pendingReview > 0 ? <p className="mt-1 text-xs text-muted-foreground">{t("billsPendingReview", { count: bills.pendingReview })}</p> : null}
      {bills.more ? <p className="mt-1 text-xs text-muted-foreground">{t("billsMore")}</p> : null}
      <p className="mt-2 text-sm text-foreground">{t("billsSettleAtResort")}</p>
    </section>
  );
}
