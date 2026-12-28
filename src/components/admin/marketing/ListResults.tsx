import { listResultsRange, type ListResults, type ResultFigures } from "convex/shared/marketingResults";
import { ChevronRight, TriangleAlert } from "lucide-react";
import Link from "@/platform/link";
import { withSearch, type Href } from "@/platform/href";
import { InfoTip } from "@/components/ui/info-tip";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { adminMarketingPath } from "../admin-routes";
import { useMarketingAccess } from "./MarketingAccess";

// "Bookings · Net · 30 d" on the Links and Campaigns lists, and the Results link to the Dashboard
// breakdown for one campaign or link (the deep link the Dashboard reads).

export type ResultsKind = "campaign" | "link";

/** `undefined` while loading, `null` when the figures couldn't load. */
export type ListResultsState = ListResults | null | undefined;

/**
 * The Dashboard broken down by campaign or link, opened on this one when `id` is given. It names the
 * column's own days (Last 30 days in Bangkok, from `today`), so the Dashboard shows the same days as
 * the list whatever range this device remembers.
 */
export function resultsHref(kind: ResultsKind, today: string, id?: string): Href {
  const { from, to } = listResultsRange(today);
  return withSearch(adminMarketingPath("dashboard"), new URLSearchParams({ breakdown: kind, ...(id ? { [kind]: id } : {}), preset: "last30", from, to }));
}

/** A row's figures; `atLeast` when the read stopped early, so more sales may be missing. */
export type RowFigures = ResultFigures & { atLeast: boolean };

/**
 * One row of a 30-day list read (Links, Campaigns, Coupons): its figures, at least these (`atLeast`)
 * when the read stopped early. A row the read didn't return had no sales if the read was complete
 * (`"none"`), and wasn't counted if it stopped early (`"unknown"`), never zero.
 */
export function readRow<T extends object>(row: T | undefined, truncated: boolean): (T & { atLeast: boolean }) | "none" | "unknown" {
  if (row) return { ...row, atLeast: truncated };
  return truncated ? "unknown" : "none";
}

/** One campaign's or link's figures: no tracked sales in a complete read reads as zero. */
export function figuresFor(results: ListResultsState, kind: ResultsKind, id: string): RowFigures | "unknown" | null | undefined {
  if (!results) return results;
  const row = (kind === "campaign" ? results.campaigns : results.links).find((item) => item.id === id);
  const read = readRow(row && { bookings: row.bookings, net: row.net }, results.truncated || !results.ready);
  return read === "none" ? { bookings: 0, net: 0, atLeast: false } : read;
}

const RESULTS_HEADING = "Bookings · Net · 30 d";

export function ResultsHeading({ results, className }: { results?: ListResultsState; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      {RESULTS_HEADING}
      <InfoTip label="About bookings and net">
        Paid stays and money in, less refunds, from guests whose last tracked visit came through it. Sale dates in the last 30 days, the same
        count as the Dashboard.
      </InfoTip>
      <PartialResults results={results} />
    </span>
  );
}

const NOTES = {
  ready: { label: "Getting ready", why: "About these figures", text: "Every past sale has to be added up once after an update, at the latest until tomorrow morning; — means not counted yet." },
  partial: { label: "Partial", why: "Why the figures are partial", text: "These 30 days have more sales than one read can cover, so some are missing. ≥ means at least this much; — means not counted. The Dashboard with fewer days has exact figures." },
  behind: { label: "Not up to date", why: "Why the figures are not up to date", text: "The last change on some sales isn’t counted here yet." },
} as const;

/** What the figures lack, and why: not made yet, a read that stopped before it covered every sale, or a change still to be counted. Nothing otherwise. */
export function PartialResults({ results, className }: { results?: Pick<ListResults, "truncated" | "ready" | "behind"> | null; className?: string }) {
  const note = !results ? null : !results.ready ? NOTES.ready : results.truncated ? NOTES.partial : results.behind ? NOTES.behind : null;
  if (!note) return null;
  return (
    <span className={cn("inline-flex items-center gap-1 normal-case tracking-normal text-amber-800 dark:text-amber-300", className)}>
      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
      <span className="text-xs font-medium">{note.label}</span>
      <InfoTip label={note.why} className="text-amber-800 hover:text-amber-950 dark:text-amber-300 dark:hover:text-amber-100">
        {note.text}
      </InfoTip>
    </span>
  );
}

/** The figures, as a link to the Dashboard breakdown. */
export function ResultsCell({
  results,
  kind,
  id,
  name,
  today,
  align = "end",
  className,
}: {
  results: ListResultsState;
  kind: ResultsKind;
  id: string;
  /** For the link's accessible name. */
  name: string;
  /** Today in Bangkok: the link opens the Dashboard on the column's 30 days. */
  today: string;
  align?: "start" | "end";
  className?: string;
}) {
  const { sales } = useMarketingAccess().capabilities;
  const figures = figuresFor(results, kind, id);
  if (!sales) return <span className={cn("text-sm text-muted-foreground", className)} title="Sales figures aren’t open to you"><span aria-hidden>—</span><span className="sr-only">Sales figures aren’t open to you</span></span>;
  if (figures === undefined) return <Skeleton className={cn("h-4 w-20", align === "end" && "ms-auto", className)} />;
  const counted = figures !== null && figures !== "unknown" ? figures : null;
  const empty = counted === null || (counted.bookings === 0 && counted.net === 0);
  const atLeast = counted?.atLeast ? "≥" : "";
  // The visible figures are part of the link's name, so speech and sight say the same thing.
  return (
    <Link
      href={resultsHref(kind, today, id)}
      title="Results"
      className={cn(
        "group inline-flex min-h-9 items-center gap-1 rounded-md text-sm tabular-nums hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-lg:min-h-11",
        align === "end" && "justify-end",
        empty ? "text-muted-foreground" : "text-foreground",
        className,
      )}
    >
      {figures === "unknown" ? (
        <>
          <span className="sr-only">Results for {name}: </span>
          <span aria-hidden>—</span>
          <span className="sr-only">{results?.ready ? "not counted, the read stopped early" : "not counted yet"}</span>
        </>
      ) : counted === null ? (
        <span>
          Results<span className="sr-only"> for {name}</span>
        </span>
      ) : (
        <>
          <span className="sr-only">Results for {name}: {atLeast ? "at least " : ""}</span>
          <span className="font-semibold">
            <span aria-hidden>{atLeast}</span>
            {counted.bookings}
          </span>
          <span className="sr-only">
            {counted.bookings === 1 ? " booking, " : " bookings, "}
            {atLeast ? "at least " : ""}
          </span>
          <span aria-hidden className="text-muted-foreground">·</span>
          <span className="whitespace-nowrap">
            <span aria-hidden>{atLeast}</span>
            {formatMoney(counted.net)}
          </span>
          <span className="sr-only"> net, last 30 days</span>
        </>
      )}
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
    </Link>
  );
}
