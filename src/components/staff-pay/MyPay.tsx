import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { METRIC_META, SALE_TYPES, rateText, type SaleType } from "convex/shared/staffPay/programme";
import { resortMidnight } from "convex/shared/time";
import { Trophy } from "lucide-react";
import { useState } from "react";
import { ItemList, ItemRow, LoadingBlock, PageTitle, SectionTitle } from "@/components/account/AccountParts";
import { LevelRoad } from "@/components/admin/staff-pay/LevelRoad";
import { StaffLevelCard } from "@/components/admin/staff-pay/StaffLevelCard";
import { SALE_TYPE_META, baht, fullDate, monthOnlyLabel, payLineKind, salaryText } from "@/components/admin/staff-pay/staff-pay-copy";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { InfoTip } from "@/components/ui/info-tip";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { StatStrip } from "@/components/ui/stat";
import { metricText, monthToDateText } from "@/lib/staff-pay/format";
import { cn } from "@/lib/utils";
import { useAskAlongside, type AskEarly } from "@/shared/convex/kept-queries";
import { formatDate } from "@/shared/format/dates";
import { SALE_TYPE_ICON } from "./sale-types";

type Summary = FunctionReturnType<typeof api.services.pay.me.summary>;

/** Asked with "is it on for me?": the server gives it only to the person themselves, and only while it is on. */
const askSummary = (ask: AskEarly) => ask(api.services.pay.me.summary, {});

/**
 * My pay: the signed-in person's own level, pay so far, last month, commission by sale type, rates, road to the next
 * level, the month's challenge and the leaderboard (which never shows pay). Everything comes from the server's `me`
 * queries, which resolve the person from the login; nothing here can ask for anyone else.
 */
export function MyPay() {
  const available = useQuery(api.services.pay.me.available, {});
  useAskAlongside(askSummary);
  if (available === undefined) return <LoadingBlock label="Loading My pay" />;
  if (!available) {
    return (
      <>
        <PageTitle>My pay</PageTitle>
        <p className="text-sm text-muted-foreground">My pay isn’t turned on. Ask the owner.</p>
      </>
    );
  }
  return (
    <InlineErrorBoundary message="My pay couldn’t load. Try again." retryLabel="Try again">
      <MyPaySummary />
    </InlineErrorBoundary>
  );
}

const lastMonthHint = (status: Summary["lastMonth"]["status"]) => (status === "paid" ? "paid" : status === "closed" ? "owed" : "not closed yet");
/** What "So far" adds up: "Salary + commission + bonus". */
function soFarHint(month: Summary["month"]) {
  const parts = [month.salary.monthFigure ? "salary" : null, "commission", month.bonus + month.topUp + month.adjustments ? "bonus" : null];
  const text = parts.filter(Boolean).join(" + ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
const UNIT_NOUN: Record<SaleType, string> = { service: "treatments", product: "items", package: "packages", session: "sessions", stayAddon: "add-ons" };

function MyPaySummary() {
  const me = useQuery(api.services.pay.me.summary, {});
  const [openType, setOpenType] = useState<SaleType | null>(null);
  if (me === undefined) return <LoadingBlock label="Loading My pay" />;
  const { level, month, lastMonth, rates, celebrate, leaderboard } = me;
  const monthName = monthOnlyLabel(month.month);
  const earning = SALE_TYPES.filter((type) => month.commission[type] !== 0 || month.counts[type] !== 0);
  return (
    <div className="grid gap-6">
      <PageTitle sub={`${monthName} so far · ${monthToDateText(me.today)}`}>My pay</PageTitle>

      {level.current ? (
        <StaffLevelCard
          className="mx-auto"
          business={me.business}
          staffId={me.staffId}
          name={me.name}
          level={level.current}
          since={fullDate(level.since ?? me.today)}
          next={level.next && level.monthsNeeded ? { name: level.next.name, monthsMet: level.monthsMet, monthsNeeded: level.monthsNeeded } : undefined}
          ladder={{ levels: level.ladder, heldIndex: level.heldIndex, conditions: level.conditions, months: level.monthsNeeded, note: level.note ?? undefined }}
          celebrateKey={celebrate ? resortMidnight(celebrate.since) : undefined}
        />
      ) : null}
      {celebrate && level.current ? (
        <div role="status" className="grid gap-1 rounded-lg bg-gold/15 p-3 text-sm">
          <span className="font-semibold">You’re {level.current.name} from {celebrate.since === me.today ? "today" : fullDate(celebrate.since)} 🎉</span>
          {celebrate.rates || celebrate.salary ? (
            <span className="text-muted-foreground">
              {[celebrate.rates, celebrate.salary ? `Your new salary of ${salaryText(celebrate.salary)} starts this month.` : null].filter(Boolean).join(" ")}
            </span>
          ) : null}
        </div>
      ) : null}

      <StatStrip items={[
        { label: "So far", value: baht(month.paySoFar), hint: soFarHint(month),
          info: `Your salary for the month, commission, and any bonus or deduction. Final once ${monthName} is closed by the owner.` },
        { label: "Commission", value: baht(month.commissionTotal), hint: [month.counts.service ? `${month.counts.service} ${UNIT_NOUN.service}` : "", "by day paid"].filter(Boolean).join(" · ") },
        { label: "Last month", value: baht(lastMonth.total), hint: `${monthOnlyLabel(lastMonth.month)}, ${lastMonthHint(lastMonth.status)}` },
      ]} />
      {me.partial ? <p className="text-[13px] text-muted-foreground">Some lines couldn’t be read, so these totals may be low.</p> : null}

      {level.next && level.monthsNeeded ? (
        <section aria-labelledby="my-pay-road" className="grid gap-2">
          <SectionTitle id="my-pay-road">Road to {level.next.name}</SectionTitle>
          <LevelRoad title={`${level.monthsNeeded} ${level.monthsNeeded === 1 ? "month" : "months running"}`} month={month.month}
            monthsMet={level.monthsMet} monthsNeeded={level.monthsNeeded} settling={level.settling} conditions={level.conditions} label={`${monthName} against the ${level.next.name} rule`}>
            {level.conditions.flatMap((condition) => condition.info ? [<p key={condition.id} className="text-xs text-muted-foreground">{condition.label}: {condition.info}</p>] : [])}
          </LevelRoad>
        </section>
      ) : null}

      <section aria-labelledby="my-pay-month" className="grid gap-1">
        <SectionTitle id="my-pay-month">This month</SectionTitle>
        {earning.length ? (
          <ul aria-label="Commission by type" className="grid">
            {earning.map((type) => (
              <li key={type} className="border-t border-border first:border-t-0">
                <button type="button" onClick={() => setOpenType(type)} className="flex min-h-14 w-full items-center gap-3 rounded-sm py-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted">{SALE_TYPE_ICON[type]}</span>
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="text-[15px] font-semibold">{SALE_TYPE_META[type].short}</span>
                    <span className="text-[13px] text-muted-foreground">{`${month.counts[type]} ${UNIT_NOUN[type]} · ${rateText(rates.rates[type])}`}</span>
                  </span>
                  <span className="shrink-0 text-[15px] font-semibold tabular-nums">{baht(month.commission[type])}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">Nothing earned yet this month.</p>}
      </section>
      <LinesSheet saleType={openType} onClose={() => setOpenType(null)} />

      {me.payLines.length ? (
        <section aria-labelledby="my-pay-lines" className="grid gap-1">
          <SectionTitle id="my-pay-lines">Bonuses and deductions</SectionTitle>
          <ItemList label="Bonuses and deductions">
            {me.payLines.map((line) => <ItemRow key={line.id} title={line.label} detail={payLineKind(line)} value={baht(line.amount)} />)}
          </ItemList>
        </section>
      ) : null}

      <section aria-labelledby="my-pay-rates" className="grid gap-1">
        <SectionTitle id="my-pay-rates">My rates</SectionTitle>
        <ItemList label="My rates">
          {SALE_TYPES.map((type) => <ItemRow key={type} title={SALE_TYPE_META[type].label} value={rateText(rates.rates[type])} />)}
          {rates.overrides.map((override) => (
            <ItemRow key={`${override.saleType}:${override.label}`} title={override.label} detail={SALE_TYPE_META[override.saleType].short} value={rateText(override.rate)} />
          ))}
        </ItemList>
      </section>

      {me.challenge.map((challenge) => {
        const segments = challenge.unit === "count" && challenge.target <= 12 ? challenge.target : 0;
        const share = challenge.target > 0 ? Math.min(1, challenge.value / challenge.target) : 1;
        return (
          <section key={challenge.id} aria-labelledby={`my-pay-challenge-${challenge.id}`} className="grid gap-2">
            <SectionTitle id={`my-pay-challenge-${challenge.id}`}>{monthName} challenge</SectionTitle>
            <div className="grid gap-1.5">
              <span className="flex items-baseline justify-between gap-3 text-[15px] font-semibold">
                <span className="min-w-0 [overflow-wrap:anywhere]">{challenge.title}</span>
                <span className="shrink-0 text-gold-text">{baht(challenge.amount)} bonus</span>
              </span>
              {segments ? (
                <span aria-hidden className="grid h-2 gap-1" style={{ gridTemplateColumns: `repeat(${segments}, minmax(0, 1fr))` }}>
                  {Array.from({ length: segments }, (_, i) => <span key={i} className={cn("rounded-full", i < Math.floor(challenge.value) ? "bg-gold" : "bg-muted")} />)}
                </span>
              ) : (
                <span aria-hidden className="h-2 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-gold" style={{ width: `${share * 100}%` }} /></span>
              )}
              <span className="text-[13px] text-muted-foreground">
                {challenge.mode === "team" ? "Team: " : ""}{metricText(challenge.unit, challenge.value, "down")} of {metricText(challenge.unit, challenge.target)}
                {challenge.metric === "packagesSold" ? " sold" : ""} · ends {formatDate(`${month.month}-${lastDay(month.month)}`, { style: "short" })}
              </span>
            </div>
          </section>
        );
      })}

      {leaderboard ? (
        <section aria-labelledby="my-pay-board" className="grid gap-1">
          <SectionTitle id="my-pay-board" extra={
            <InfoTip label="About the leaderboard">
              Ranks by {METRIC_META[leaderboard.metric].label.toLowerCase()}, never by pay. The owner can turn it off or show team totals only.
            </InfoTip>
          }>{METRIC_META[leaderboard.metric].label} · {monthOnlyLabel(leaderboard.month)}</SectionTitle>
          {leaderboard.mode === "team" ? (
            <ItemList label="Team totals">
              <ItemRow title="Team average" detail={`${leaderboard.count} ${leaderboard.count === 1 ? "person" : "people"}`} value={metricText(leaderboard.unit, Math.round(leaderboard.average))} />
              {leaderboard.unit === "count" ? <ItemRow title="Team total" value={metricText(leaderboard.unit, leaderboard.total)} /> : null}
            </ItemList>
          ) : (
            <ItemList label="Leaderboard">
              {leaderboard.top.map((row, i) => (
                <ItemRow
                  key={`${row.rank}:${row.firstName}:${i}`}
                  media={<StaffAvatar staff={{ name: row.firstName, color: row.color, avatarUrl: row.avatarUrl ?? undefined }} className="size-8" />}
                  title={<span className="inline-flex items-center gap-1">{`${row.rank}. ${row.firstName}`}{row.rank === 1 ? <Trophy aria-label="Top" className="size-3.5 text-gold-text" /> : null}</span>}
                  value={metricText(leaderboard.unit, row.value)}
                />
              ))}
              {leaderboard.own ? (
                <ItemRow
                  className="rounded-md bg-primary/5"
                  title={`${leaderboard.own.rank}. You`}
                  detail={leaderboard.own.rank > 3 ? `${metricText(leaderboard.unit, leaderboard.own.gapToThird, "up")} from 3rd place` : "In the top 3"}
                  value={metricText(leaderboard.unit, leaderboard.own.value)}
                />
              ) : null}
            </ItemList>
          )}
        </section>
      ) : null}
    </div>
  );
}

const lastDay = (month: string) => String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate());

/** The lines behind one sale type this month, from the person's own ledger. */
function LinesSheet({ saleType, onClose }: { saleType: SaleType | null; onClose: () => void }) {
  return (
    <Sheet open={saleType !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side="bottom" className="md:bottom-4 md:left-1/2 md:right-auto md:w-[30rem] md:-translate-x-1/2 md:rounded-2xl md:border">
        <SheetHeader>
          <SheetTitle>{saleType ? SALE_TYPE_META[saleType].label : "Lines"}</SheetTitle>
          <SheetDescription>This month, with the rate saved when each was paid.</SheetDescription>
        </SheetHeader>
        {saleType ? <Lines saleType={saleType} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function Lines({ saleType }: { saleType: SaleType }) {
  const result = useQuery(api.services.pay.me.lines, { saleType });
  if (result === undefined) return <Spinner label="Loading lines" />;
  if (!result.lines.length) return <p className="text-sm text-muted-foreground">Nothing this month.</p>;
  return (
    <div className="grid gap-1.5">
      <ItemList label="Lines">
        {result.lines.map((line) => (
          <ItemRow
            key={line.id}
            title={line.label}
            detail={`${formatDate(line.day, { style: "short" })}${line.ref !== null ? ` · ${typeof line.ref === "number" ? `#${line.ref}` : line.ref}` : ""} · ${line.base ? `${baht(line.base)} · ` : ""}${rateText(line.rate)}`}
            value={baht(line.amount)}
          />
        ))}
      </ItemList>
      {result.partial ? <p className="text-[13px] text-muted-foreground">Showing the newest 200 lines.</p> : null}
    </div>
  );
}
