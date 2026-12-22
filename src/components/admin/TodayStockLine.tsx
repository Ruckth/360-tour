import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import {
  countsToReviewHref, deliveriesDueHref, expiredLotsHref, heldDeliveriesHref, jobCount, lowStockHref,
  receiveOrderHref, recountHref, requestsToApproveHref, requestsToOrderHref, transfersArrivingHref,
} from "@/components/stock/job-links";
import type { AppHref } from "@/platform/href";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useStaffAccess } from "./staff-access";
import { useStockBranch } from "./use-stock-branch";

type Summary = FunctionReturnType<typeof api.commerce.stockToday.summary>;
type Low = FunctionReturnType<typeof api.commerce.stockToday.lowStock>;
type Job = { key: string; href: AppHref; message: string; values?: ReturnType<typeof jobCount> };

/**
 * The line is always one row of one height, loading or not, so Today below it never moves. It scrolls sideways; where
 * there is a mouse, the row also keeps room for a thin scrollbar.
 */
const ROW = "h-11 pointer-fine:h-14";

/** The jobs in the order they are shown, each opening where it is done. */
function jobsOf(summary: Summary, low: Low | undefined): Job[] {
  const jobs: Job[] = [];
  const add = (key: string, job: { count: number; more: boolean } | undefined, href: () => AppHref, message = key) => {
    if (job) jobs.push({ key, href: href(), message, values: jobCount(job) });
  };
  const { deliveriesDue: due, transfersArriving: arriving, countsToReview: review } = summary;
  // One order this person can receive opens its receive sheet; several, or someone else's job, open the list.
  add("deliveriesDue", due, () => (due?.orderId ? receiveOrderHref(due.orderId) : deliveriesDueHref()), due?.theirs ? "deliveriesDueTheirs" : "deliveriesDue");
  add("transfersArriving", arriving, () => transfersArrivingHref(arriving?.transferId));
  add("requestsToApprove", summary.requestsToApprove, requestsToApproveHref);
  add("requestsToOrder", summary.requestsToOrder, requestsToOrderHref);
  add("heldDeliveries", summary.heldDeliveries, heldDeliveriesHref);
  add("countsToReview", review, () => countsToReviewHref(review?.sessionId));
  add("recount", summary.recount, recountHref);
  add("expiredLots", summary.expiredLots, expiredLotsHref);
  if (low) {
    if ("unknown" in low) jobs.push({ key: "lowStock", href: lowStockHref(), message: "lowStockUnknown" });
    else add("lowStock", low, lowStockHref);
  }
  return jobs;
}

/** Whether the line showed the last time it was read on this device; undefined before the first answer. */
function shownLast(key: string): boolean | undefined {
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? undefined : stored === "1";
  } catch {
    return undefined;
  }
}

/**
 * Today's Stock line at the working branch: the jobs waiting that this person's stock roles let them act on. Nothing
 * for people without a stock role, when nothing waits, or when the read fails.
 */
export function TodayStockLine({ today }: { today: string }) {
  const { branch, email } = useStockBranch();
  const access = useStaffAccess();
  if (!branch) return null;
  const holdsRole = access.stockBranchIds?.includes(branch.id) === true;
  // An owner needs no stock role to have a count to review.
  return <StockJobs key={branch.id} branchId={branch.id} today={today} storageKey={`today-stock-line:${email}:${branch.id}`}
    holdsRole={holdsRole} mayShow={holdsRole || access.role === "owner"} />;
}

function StockJobs({ branchId, today, storageKey, holdsRole, mayShow }: {
  branchId: Id<"branches">; today: string; storageKey: string; holdsRole: boolean; mayShow: boolean;
}) {
  const result = useQueryStatus(api.commerce.stockToday.summary, { branchId, today });
  // Read on its own and shown last, so it can arrive after the others without moving them.
  const low = useQueryStatus(api.commerce.stockToday.lowStock, { branchId });
  const jobs = result.data ? jobsOf(result.data, low.data) : [];
  const shows = jobs.length > 0;
  const loading = result.status === "pending" || (!shows && low.status === "pending");
  const answered = result.status === "success" && low.status !== "pending";
  useEffect(() => {
    if (!answered) return;
    try {
      window.localStorage.setItem(storageKey, shows ? "1" : "0");
    } catch {
      // Private mode or a full quota: the next load goes by the role alone.
    }
  }, [answered, shows, storageKey]);
  if (loading) {
    return mayShow && (shownLast(storageKey) ?? holdsRole) ? <div aria-hidden="true" className={ROW} /> : null;
  }
  return shows ? <JobList jobs={jobs} /> : null;
}

function JobList({ jobs }: { jobs: Job[] }) {
  const t = useTranslations("Commerce.stock.today");
  return (
    <nav aria-label={t("label")} className="min-w-0">
      <ul className={cn(ROW, "flex items-start gap-x-2 overflow-x-auto overflow-y-hidden [scrollbar-width:thin]")}>
        {jobs.map((job, index) => (
          <li key={job.key} className="flex shrink-0 items-center gap-x-2">
            <Link href={job.href} className="inline-flex min-h-11 items-center whitespace-nowrap rounded text-sm font-semibold underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              {t(job.message, job.values)}
            </Link>
            {index < jobs.length - 1 ? <span aria-hidden="true" className="text-muted-foreground">·</span> : null}
          </li>
        ))}
      </ul>
    </nav>
  );
}
