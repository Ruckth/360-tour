import { useConvex } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { resortMidnight, resortTodayIso } from "convex/shared/time";
import { useEffect, useId, useState, type ReactNode } from "react";
import { BarList, type BarRow } from "@/components/ui/bar-list";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { staffCalendarHref } from "@/lib/staff-links";
import type { Href } from "@/platform/href";
import Link from "@/platform/link";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { pluralize } from "../../admin-bulk";
import { personLabel } from "../../person-label";

export type Given = NonNullable<FunctionReturnType<typeof api.marketing.report.givenAway>>;
type Way = "coupons" | "discounts" | "customPrices" | "refunds" | "goodwill";
type Row = Given[Way]["rows"][number];
type Opens = { orderHref: (orderId: string) => Href; onOpenStay?: (bookingId: string) => void };

const WAYS: { key: Way; label: string }[] = [
  { key: "coupons", label: "Coupons" }, { key: "discounts", label: "Staff discounts" }, { key: "customPrices", label: "Custom prices at the till" },
  { key: "refunds", label: "Refunds" }, { key: "goodwill", label: "Goodwill" },
];

/** What the closed line says: these are nowhere else on the page. */
const BY_STAFF = [["discounts", "staff discounts"], ["customPrices", "custom prices"], ["goodwill", "goodwill"]] as const;

/** Asked once for the dates on screen, like the report above it: every sale would otherwise read them all again. */
export function GivenAway({ from, to, asOf, ...opens }: { from: string; to: string; asOf: number } & Opens) {
  const convex = useConvex();
  const [tries, setTries] = useState(0);
  const asked = `${from}|${to}|${asOf}|${tries}`;
  const [read, setRead] = useState<{ asked: string; given: Given | null | undefined; failed?: true }>();
  useEffect(() => {
    let live = true;
    convex.query(api.marketing.report.givenAway, { from, to }).then(
      (given) => { if (live) setRead({ asked, given }); },
      () => { if (live) setRead({ asked, given: undefined, failed: true }); },
    );
    return () => { live = false; };
  }, [convex, from, to, asked]);
  const current = read?.asked === asked ? read : undefined;
  if (current?.failed) return <p className="flex flex-wrap items-center gap-x-2 text-sm"><span role="status">Could not read what was given away.</span><Button variant="ghost" className="min-h-11" aria-label="Try again: given away" onClick={() => setTries((count) => count + 1)}>Try again</Button></p>;
  return <GivenAwayView given={current?.given} {...opens} />;
}

/**
 * One line until it is opened: what staff gave, as the tiles above already say coupons and refunds. Open, one bar for each way;
 * a tap on a bar opens who gave it and on which bill. Villa prices are told apart, in no bar.
 */
export function GivenAwayView({ given, ...opens }: { given: Given | null | undefined } & Opens) {
  const title = useId();
  const [open, setOpen] = useState<string | null>(null);
  if (given === null) return null;
  const heading = <h2 id={title} className="inline text-base font-semibold text-foreground">Given away</h2>;
  // Goodwill in sessions has no amount of its own: the sessions are what was given.
  const said = (key: Way, { amount }: Given[Way]) => key === "goodwill" && given?.goodwill.units
    ? [pluralize(given.goodwill.units, "session"), ...(amount ? [formatMoney(amount)] : [])].join(" + ") : formatMoney(amount);
  const rows = given ? WAYS.flatMap(({ key, label }): BarRow[] => {
    const { amount, count, rows } = given[key];
    return count ? [{ key, label, amount, value: said(key, given[key]), ...(rows.length ? { detail: () => <GivenRows label={label} rows={rows} count={count} {...opens} /> } : {}) }] : [];
  }) : [];
  const byStaff = given ? BY_STAFF.flatMap(([key, name]) => given[key].count ? [`${name} ${said(key, given[key])}`] : []) : [];
  return (
    <section aria-labelledby={title} data-testid="given-away" className="grid min-w-0 gap-1">
      {given === undefined || !rows.length && !given.villas.count && !given.partial ? (
        <p className="py-2 text-sm text-muted-foreground">{heading} · <span role="status">{given ? "nothing in these dates" : "loading…"}</span></p>
      ) : (
        <Disclosure label={heading} hint={byStaff.length ? `${given.partial ? "at least " : ""}${byStaff.join(", ")}` : undefined}>
          {given.partial ? <p role="status" className="text-sm text-muted-foreground">Too many bills for one look: these are at least the amounts. Choose fewer days.</p> : null}
          {rows.length ? <BarList label="Given away" rows={rows} open={open} onOpen={setOpen} /> : <p className="text-sm text-muted-foreground">Nothing in these dates.</p>}
          {given.villas.count ? (
            <VillaPrices villas={given.villas} {...opens} />
          ) : null}
        </Disclosure>
      )}
    </section>
  );
}

function VillaPrices({ villas, ...opens }: { villas: Given["villas"] } & Opens) {
  const words = <span className="text-sm">Villa prices agreed for {pluralize(villas.count, "stay")}: <span className="tabular-nums">{formatMoney(villas.agreed)}</span>, list price <span className="tabular-nums">{formatMoney(villas.list)}</span></span>;
  return (
    <div className="border-t border-border pt-1">
      {villas.rows.length ? <Disclosure label={words}><GivenRows label="Villa prices" rows={villas.rows} count={villas.count} {...opens} /></Disclosure> : <p className="py-2">{words}</p>}
      <p className="text-xs text-muted-foreground">Not in the bars: a villa price can be a deal, not a discount.</p>
    </div>
  );
}

function GivenRows({ label, rows, count, orderHref, onOpenStay }: { label: string; rows: Row[]; count: number } & Opens) {
  return (
    <>
      <ul aria-label={label} className="divide-y divide-border text-sm">
        {rows.map((row) => (
          <li key={row.key} className="flex min-h-11 flex-wrap items-center gap-x-3 py-1">
            <span className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
              <RowTitle row={row} orderHref={orderHref} onOpenStay={onOpenStay} />
              <span className="block text-xs text-muted-foreground">
                {[staffDate(resortMidnight(row.day)), row.by ? row.by.split(", ").map(personLabel).join(", ") : null, row.units ? pluralize(row.units, "session") : null].filter(Boolean).join(" · ")}
              </span>
            </span>
            <span className="ms-auto text-end tabular-nums">
              {row.list !== undefined && row.agreed !== undefined ? <>{formatMoney(row.agreed)}<span className="block text-xs text-muted-foreground">list {formatMoney(row.list)}</span></> : formatMoney(row.amount)}
            </span>
          </li>
        ))}
      </ul>
      {count > rows.length ? <p className="pt-1 text-xs text-muted-foreground">The newest {rows.length} of {count}.</p> : null}
    </>
  );
}

function RowTitle({ row: { open, title }, orderHref, onOpenStay }: { row: Row; orderHref: Opens["orderHref"]; onOpenStay: Opens["onOpenStay"] }): ReactNode {
  const line = "inline-flex min-h-11 items-center text-start font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring";
  if (open?.kind === "order") return <Link href={orderHref(open.id)} className={line}>{title}</Link>;
  if (open?.kind === "stay" && onOpenStay) return <button type="button" className={line} onClick={() => onOpenStay(open.id)}>{title}</button>;
  if (open?.kind === "visit" && open.start !== undefined) return <Link href={staffCalendarHref({ date: resortTodayIso(open.start), appointmentId: open.id })} className={line}>{title}</Link>;
  return <span className="font-medium">{title}</span>;
}
