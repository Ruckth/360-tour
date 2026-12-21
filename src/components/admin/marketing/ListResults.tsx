import type { ListResults, ResultFigures } from "convex/shared/marketingResults";
import { ChevronRight } from "lucide-react";
import Link from "@/platform/link";
import { withSearch, type Href } from "@/platform/href";
import { InfoTip } from "@/components/ui/info-tip";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { adminMarketingPath } from "../admin-routes";

// "Bookings · Net · 30 d" on the Links and Campaigns lists, and the Results link to the Dashboard
// breakdown for one campaign or link (the deep link the Dashboard reads).

export type ResultsKind = "campaign" | "link";

/** `undefined` while loading, `null` when the figures couldn't load. */
export type ListResultsState = ListResults | null | undefined;

/**
 * The Dashboard broken down by campaign or link, opened on this one when `id` is given. It asks for
 * Last 30 days too, so the Dashboard shows the same days as the list's column whatever range this
 * device remembers.
 */
export function resultsHref(kind: ResultsKind, id?: string): Href {
  return withSearch(adminMarketingPath("dashboard"), new URLSearchParams({ breakdown: kind, ...(id ? { [kind]: id } : {}), preset: "last30" }));
}

/** One row's figures; a campaign or link with no tracked sales reads as zero. */
export function figuresFor(results: ListResultsState, kind: ResultsKind, id: string): ResultFigures | null | undefined {
  if (!results) return results;
  const row = (kind === "campaign" ? results.campaigns : results.links).find((item) => item.id === id);
  return row ?? { bookings: 0, net: 0 };
}

export const RESULTS_HEADING = "Bookings · Net · 30 d";

export function ResultsHeading({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      {RESULTS_HEADING}
      <InfoTip label="About bookings and net">
        Paid stays and money in, less refunds, from guests whose last tracked visit came through it. Sale dates in the last 30 days, the same
        count as the Dashboard.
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
  align = "end",
  className,
}: {
  results: ListResultsState;
  kind: ResultsKind;
  id: string;
  /** For the link's accessible name. */
  name: string;
  align?: "start" | "end";
  className?: string;
}) {
  const figures = figuresFor(results, kind, id);
  if (figures === undefined) return <Skeleton className={cn("h-4 w-20", align === "end" && "ms-auto", className)} />;
  const empty = figures === null || (figures.bookings === 0 && figures.net === 0);
  // The visible figures are part of the link's name, so speech and sight say the same thing.
  return (
    <Link
      href={resultsHref(kind, id)}
      title="Results"
      className={cn(
        "group inline-flex min-h-9 items-center gap-1 rounded-md text-sm tabular-nums hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-lg:min-h-11",
        align === "end" && "justify-end",
        empty ? "text-muted-foreground" : "text-foreground",
        className,
      )}
    >
      {figures === null ? (
        <span>
          Results<span className="sr-only"> for {name}</span>
        </span>
      ) : (
        <>
          <span className="sr-only">Results for {name}: </span>
          <span className="font-semibold">{figures.bookings}</span>
          <span className="sr-only">{figures.bookings === 1 ? " booking," : " bookings,"}</span>
          <span aria-hidden className="text-muted-foreground">·</span>
          <span className="whitespace-nowrap">{formatMoney(figures.net)}</span>
          <span className="sr-only"> net, last 30 days</span>
        </>
      )}
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
    </Link>
  );
}
