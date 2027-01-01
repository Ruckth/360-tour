import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { METRIC_META, SALE_TYPES, rateText, type SaleType } from "convex/shared/staffPay/programme";
import { monthBounds, monthOf } from "convex/shared/calendar";
import { resortMidnight } from "convex/shared/time";
import { Trophy } from "lucide-react";
import { useCallback, useState } from "react";
import { ItemList, ItemRow, LoadingBlock, PageTitle, SectionTitle } from "@/components/account/AccountParts";
import { LevelRoad } from "@/components/admin/staff-pay/LevelRoad";
import { StaffLevelCard } from "@/components/admin/staff-pay/StaffLevelCard";
import { SALE_TYPE_META, baht, fullDate, monthOnlyLabel, monthYearLabel, payLineKind, payLineWhen, salaryText } from "@/components/admin/staff-pay/staff-pay-copy";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Disclosure } from "@/components/ui/disclosure";
import { InfoTip } from "@/components/ui/info-tip";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { StatStrip } from "@/components/ui/stat";
import { StepList, TRANSFER_STEP_LABELS, type TransferStep, type TransferStepState } from "@/components/ui/transfer-steps";
import { metricText, monthToDateText } from "@/lib/staff-pay/format";
import { cn } from "@/lib/utils";
import { useAskAlongside, type AskEarly } from "@/shared/convex/kept-queries";
import { formatDate, useResortBusinessDate } from "@/shared/format/dates";
import { SALE_TYPE_ICON } from "./sale-types";

type Summary = FunctionReturnType<typeof api.services.pay.me.summary>;

/**
 * My pay: the signed-in person's own pay for this month and last month, by sale type, with bonuses and where the month
 * stands; and for this month their level, rates, road to the next level, challenge and the leaderboard (which never shows
 * pay). Everything comes from the server's `me` queries, which resolve the person from the login; nothing here can ask
 * for anyone else. Each read carries the resort day, so a page left open moves on with the month.
 */
export function MyPay() {
  const seenOn = useResortBusinessDate();
  const available = useQuery(api.services.pay.me.available, { seenOn });
  // Asked with "is it on for me?": the server gives it only to the person themselves, and only while it is on.
  useAskAlongside(useCallback((ask: AskEarly) => ask(api.services.pay.me.summary, { seenOn }), [seenOn]));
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
      <MyPayMonths key={monthOf(seenOn)} seenOn={seenOn} />
    </InlineErrorBoundary>
  );
}

/**
 * The month on screen. It opens on the one the server chooses (last month until it is paid, then this one) and stays on it:
 * a month marked paid while someone reads it says so, instead of turning into the other month.
 */
function MyPayMonths({ seenOn }: { seenOn: string }) {
  const [chosen, setChosen] = useState<string | null>(null);
  // The last month shown and the switch's months: they stay on screen while the other month is on its way.
  const [shown, setShown] = useState<string | null>(null);
  const [months, setMonths] = useState<string[]>([]);
  const me = useQuery(api.services.pay.me.summary, chosen ? { month: chosen, seenOn } : { seenOn });
  if (me) {
    const opens = me.month.month, both = me.months.map((row) => row.month);
    if (!chosen && shown && shown !== opens && both.includes(shown)) setChosen(shown);
    else if (shown !== opens) setShown(opens);
    if (months.join() !== both.join()) setMonths(both);
  }
  const current = chosen ?? shown;
  if (!current) return <LoadingBlock label="Loading My pay" />;
  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <PageTitle sub={current === monthOf(seenOn) ? `${monthOnlyLabel(current)} so far · ${monthToDateText(seenOn)}` : monthYearLabel(current)}>My pay</PageTitle>
        {months.length > 1 ? (
          <SegmentedTabs id="my-pay" label="Month" variant="pill" fill value={current} onValueChange={setChosen}
            tabs={months.map((month) => ({ value: month, label: monthOnlyLabel(month) }))} />
        ) : null}
      </div>
      <div {...(months.length > 1 ? tabPanelProps("my-pay", current) : {})} className="grid gap-6">
        {me && me.month.month === current ? <MyPayMonth key={current} me={me} seenOn={seenOn} /> : <LoadingBlock label={`Loading ${monthOnlyLabel(current)}`} />}
      </div>
    </div>
  );
}

/** What the total adds up: "Salary + commission + bonus − deductions". */
function totalHint(month: Summary["month"], payLines: Summary["payLines"]) {
  const added = payLines.filter((line) => !line.origin);
  const parts = [month.salary.monthFigure ? "salary" : null, "commission", added.length < payLines.length ? "day pay" : null, added.some((line) => line.amount > 0) ? "bonus" : null];
  const text = `${parts.filter(Boolean).join(" + ")}${added.some((line) => line.amount < 0) ? " − deductions" : ""}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
const linesTitle = (lines: Summary["payLines"]) => lines.some((line) => line.origin) ? "Day pay, bonuses and deductions" : "Bonuses and deductions";
const UNIT_NOUN: Record<SaleType, string> = { service: "treatment", product: "item", package: "package", session: "session", stayAddon: "add-on" };
const countText = (count: number, type: SaleType) => `${count} ${UNIT_NOUN[type]}${count === 1 ? "" : "s"}`;

function salaryCell({ kind, amount, monthFigure }: Summary["month"]["salary"], payLines: Summary["payLines"]) {
  // Pay by the day or hour is a line of its own once the owner has added it.
  if (monthFigure === null) return { label: "Salary", value: salaryText({ kind, amount }), hint: payLines.some((line) => line.origin) ? "In the total, below" : "Not in the total" };
  return { label: "Salary", value: baht(monthFigure), hint: kind === "none" && !monthFigure ? "None" : "For the month" };
}

/** Counting until the owner closes the month, then closed, then paid. */
function monthSteps({ month, status, closedAt, paidAt }: Summary["month"], today: string): (TransferStep & { state: TransferStepState })[] {
  const day = (at: number | undefined) => (at === undefined ? undefined : formatDate(at));
  const end = monthBounds(month).endDate;
  if (status === "open") {
    return [
      { title: "Counting", state: "active", detail: today <= end ? `Each sale counts on the day it’s paid, until ${formatDate(end, { style: "short" })}` : `${monthOnlyLabel(month)} has ended. The owner checks it, then closes it.` },
      { title: "Closed", state: "pending" }, { title: "Paid", state: "pending" },
    ];
  }
  const paid = status === "paid";
  return [
    { title: "Counted", state: "done", detail: `To ${formatDate(end, { style: "short" })}` },
    { title: "Closed", state: "done", detail: day(closedAt) },
    { title: "Paid", state: paid ? "done" : "pending", detail: paid ? day(paidAt) : "Not paid yet" },
  ];
}
const STEP_LABELS = { ...TRANSFER_STEP_LABELS, active: "now" };

/** "Services 10%, products 10%": what most of their sales earn; the rest is inside. */
const ratesHint = ({ rates }: NonNullable<Summary["rates"]>) => `${SALE_TYPE_META.service.short} ${rateText(rates.service)}, ${SALE_TYPE_META.product.short.toLowerCase()} ${rateText(rates.product)}`;

function MyPayMonth({ me, seenOn }: { me: Summary; seenOn: string }) {
  const [openType, setOpenType] = useState<SaleType | null>(null);
  const { level, month, rates, celebrate, leaderboard } = me;
  const monthName = monthOnlyLabel(month.month);
  const thisMonth = month.month === monthOf(me.today);
  const earning = SALE_TYPES.filter((type) => month.commission[type] !== 0 || month.counts[type] !== 0);
  return (
    <>
      {thisMonth && level?.current ? (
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
      {celebrate && level?.current ? (
        <div role="status" className="grid gap-1 rounded-lg bg-gold/15 p-3 text-sm">
          <span className="font-semibold">You’re {level.current.name} from {celebrate.since === me.today ? "today" : fullDate(celebrate.since)} 🎉</span>
          {celebrate.rates || celebrate.salary ? (
            <span className="text-muted-foreground">
              {[celebrate.rates, celebrate.salary ? `Your new salary of ${salaryText(celebrate.salary)} starts this month.` : null].filter(Boolean).join(" ")}
            </span>
          ) : null}
        </div>
      ) : null}

      <StatStrip rows plain items={[
        { label: month.status === "open" ? "So far" : "Total", value: baht(month.paySoFar), hint: totalHint(month, me.payLines),
          info: month.status === "open" ? `Your salary for the month, commission, and any bonus or deduction. Final once ${monthName} is closed by the owner.` : `What ${monthName} came to when the owner closed it. It doesn’t change after that: a later correction counts in the month it’s made.` },
        { label: "Commission", value: baht(month.commissionTotal), hint: month.counts.service ? countText(month.counts.service, "service") : "By day paid" },
        salaryCell(month.salary, me.payLines),
      ]} />
      <StepList still label={`${monthName}, where it stands`} steps={monthSteps(month, seenOn)} stepLabels={STEP_LABELS} />
      {me.partial ? <p className="text-[13px] text-muted-foreground">Some lines couldn’t be read, so these totals may be low.</p> : null}

      {thisMonth && level?.next && level.monthsNeeded ? (
        <section aria-labelledby="my-pay-road" className="grid gap-2">
          <SectionTitle id="my-pay-road">Road to {level.next.name}</SectionTitle>
          <LevelRoad title={`${level.monthsNeeded} ${level.monthsNeeded === 1 ? "month" : "months running"}`} month={month.month}
            monthsMet={level.monthsMet} monthsNeeded={level.monthsNeeded} settling={level.settling} conditions={level.conditions} label={`${monthName} against the ${level.next.name} rule`}>
            {level.conditions.flatMap((condition) => condition.info ? [<p key={condition.id} className="text-xs text-muted-foreground">{condition.label}: {condition.info}</p>] : [])}
          </LevelRoad>
        </section>
      ) : null}

      <section aria-labelledby="my-pay-month" className="grid gap-1">
        <SectionTitle id="my-pay-month">{thisMonth ? "This month" : monthName}</SectionTitle>
        {earning.length ? (
          <ul aria-label="Commission by type" className="grid">
            {earning.map((type) => (
              <li key={type} className="border-t border-border first:border-t-0">
                <button type="button" onClick={() => setOpenType(type)} className="flex min-h-14 w-full items-center gap-3 rounded-sm py-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted">{SALE_TYPE_ICON[type]}</span>
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="text-[15px] font-semibold">{SALE_TYPE_META[type].short}</span>
                    <span className="text-[13px] text-muted-foreground">{`${countText(month.counts[type], type)}${rates ? ` · ${rateText(rates.rates[type])}` : ""}`}</span>
                  </span>
                  <span className="shrink-0 text-[15px] font-semibold tabular-nums">{baht(month.commission[type])}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">{month.status === "open" ? "Nothing earned yet." : `No commission in ${monthName}.`}</p>}
        {rates ? (
          <Disclosure label="My rates" hint={ratesHint(rates)} className="border-t border-border">
            <ItemList label="My rates">
              {SALE_TYPES.map((type) => <ItemRow key={type} title={SALE_TYPE_META[type].label} value={rateText(rates.rates[type])} />)}
              {rates.overrides.map((override) => (
                <ItemRow key={`${override.saleType}:${override.label}`} title={override.label} detail={SALE_TYPE_META[override.saleType].short} value={rateText(override.rate)} />
              ))}
            </ItemList>
          </Disclosure>
        ) : null}
      </section>
      <LinesSheet saleType={openType} month={month.month} seenOn={seenOn} thisMonth={thisMonth} onClose={() => setOpenType(null)} />

      {me.payLines.length ? (
        <section aria-labelledby="my-pay-lines" className="grid gap-1">
          <SectionTitle id="my-pay-lines">{linesTitle(me.payLines)}</SectionTitle>
          <ItemList label={linesTitle(me.payLines)}>
            {me.payLines.map((line) => <ItemRow key={line.id} title={line.label} detail={line.atClose ? `${payLineKind(line)}, added when ${monthName} is closed` : payLineKind(line)} value={baht(line.amount)} />)}
          </ItemList>
        </section>
      ) : null}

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
    </>
  );
}

const lastDay = (month: string) => String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate());

type LinesOf = { month: string; seenOn: string };

/** The lines behind one sale type in the month on screen, from the person's own ledger. */
function LinesSheet({ saleType, thisMonth, onClose, ...of }: LinesOf & { saleType: SaleType | null; thisMonth: boolean; onClose: () => void }) {
  return (
    <Sheet open={saleType !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side="bottom" className="md:bottom-4 md:left-1/2 md:right-auto md:w-[30rem] md:-translate-x-1/2 md:rounded-2xl md:border">
        <SheetHeader>
          <SheetTitle>{saleType ? SALE_TYPE_META[saleType].label : "Lines"}</SheetTitle>
          <SheetDescription>{thisMonth ? "This month" : monthOnlyLabel(of.month)}, with the rate saved when each was paid.</SheetDescription>
        </SheetHeader>
        {saleType ? <Lines saleType={saleType} {...of} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function Lines({ saleType, month, seenOn }: LinesOf & { saleType: SaleType }) {
  const result = useQuery(api.services.pay.me.lines, { saleType, month, seenOn });
  if (result === undefined) return <Spinner label="Loading lines" />;
  if (!result.lines.length) return <p className="text-sm text-muted-foreground">Nothing here.</p>;
  return (
    <div className="grid gap-1.5">
      <ItemList label="Lines">
        {result.lines.map((line) => (
          <ItemRow
            key={line.id}
            title={line.label}
            detail={[payLineWhen(line, saleType), line.ref === null ? "" : typeof line.ref === "number" ? `#${line.ref}` : line.ref, line.base ? baht(line.base) : "", rateText(line.rate)].filter(Boolean).join(" · ")}
            value={baht(line.amount)}
          />
        ))}
      </ItemList>
      {result.partial ? <p className="text-[13px] text-muted-foreground">Showing the newest 200 lines.</p> : null}
    </div>
  );
}
