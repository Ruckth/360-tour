import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useId } from "react";
import { SplitBar, SplitKey } from "@/components/stock/SplitBar";
import { InfoTip } from "@/components/ui/info-tip";
import { Spinner } from "@/components/ui/spinner";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { formatMoney } from "@/shared/format";
import { useResortBusinessDate } from "@/shared/format/dates";

type Owed = NonNullable<FunctionReturnType<typeof api.pos.vouchers.owed>>;
const PARTS = [["vouchers", "Gift vouchers", "first"], ["sessions", "Package sessions", "second"], ["credit", "Credit", "third"]] as const;
const sessions = (count: number) => `${count} ${count === 1 ? "session" : "sessions"}`;

/** What this month did to one part. A refund shows only when there was one. */
const month = ({ sold, used, givenBack }: Owed["credit"]) =>
  [`sold ${formatMoney(sold)}`, `used ${formatMoney(used)}`, ...(givenBack ? [`refunded ${formatMoney(givenBack)}`] : [])].join(" · ");

/** What guests paid for and haven't used yet: vouchers, sessions and credit in one bar, each with this month's sold and used. */
export function StillOwed() {
  const id = useId();
  const read = useQueryStatus(api.pos.vouchers.owed, { day: useResortBusinessDate() });
  if (read.status === "pending") return <Spinner label="Loading what is still owed" />;
  if (read.status === "error") return <p role="alert" className="text-sm text-destructive">What is still owed didn&apos;t load. Check the connection and try again.</p>;
  if (!read.data) return null;
  const { goodwill, kept, more } = read.data, data = read.data;
  const atLeast = more ? "At least " : "";
  const total = PARTS.reduce((sum, [key]) => sum + data[key].owed, 0);
  // A part nobody ever bought, such as credit while it is off, says nothing.
  const parts = PARTS.filter(([key]) => Object.values(data[key]).some(Boolean));
  const gifts = [goodwill.amount ? formatMoney(goodwill.amount) : null, goodwill.sessions ? sessions(goodwill.sessions) : null].filter(Boolean).join(" and ");
  return (
    <section aria-labelledby={id} className="grid gap-3 text-sm" data-testid="still-owed">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={id} className="flex items-center gap-1.5 text-base font-semibold">Still owed to guests
          <InfoTip label="About what is still owed">What guests paid for and haven&apos;t used yet. A session counts its share of what the package cost. The month&apos;s figures start on the 1st.</InfoTip>
        </h2>
        <p className="ms-auto text-base font-semibold tabular-nums">{atLeast}{formatMoney(total)}</p>
      </div>
      {parts.length ? (
        <>
          <SplitBar className="h-2.5" parts={PARTS.map(([key, , tone]) => ({ units: data[key].owed, tone }))} />
          <ul className="divide-y divide-border">
            {parts.map(([key, name, tone]) => (
              <li key={key} className="grid gap-0.5 py-2">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="flex items-center gap-2 font-medium"><SplitKey tone={tone} />{name}</span>
                  <span className="ms-auto font-semibold tabular-nums">{key === "sessions" ? <span className="font-normal text-muted-foreground">{sessions(data.sessions.count)} · </span> : null}{formatMoney(data[key].owed)}</span>
                </span>
                <span className="ps-4.5 text-muted-foreground tabular-nums">This month: {month(data[key])}</span>
              </li>
            ))}
          </ul>
        </>
      ) : <p className="text-muted-foreground">Nothing now. Vouchers, sessions and credit that guests paid for show here until they are used.</p>}
      {gifts ? <p className="text-muted-foreground" data-testid="still-owed-goodwill">Goodwill, not counted above: {gifts}, given by the resort.</p> : null}
      {kept ? <p className="text-muted-foreground" data-testid="still-owed-kept">Ended, not counted above: packages past their last day still hold {formatMoney(kept)}. A manager can refund or extend them.</p> : null}
    </section>
  );
}
