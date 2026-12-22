import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useRef } from "react";
import { useTranslations } from "use-intl";
import {
  countsToReviewHref, deliveriesDueHref, expiredLotsHref, heldDeliveriesHref, jobCount, lowStockHref,
  receiveOrderHref, recountHref, requestsToApproveHref, requestsToOrderHref, transfersArrivingHref,
} from "@/components/stock/job-links";
import type { AppHref } from "@/platform/href";
import Link from "@/platform/link";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useStockBranch } from "./use-stock-branch";

type Summary = FunctionReturnType<typeof api.commerce.stockToday.summary>;
type Job = { key: string; href: AppHref; message: string; values?: ReturnType<typeof jobCount> };

/** One 44 px line, held while the first answer for a branch is still loading. */
const ONE_LINE = 44;

/** The jobs in the order they are shown, each opening where it is done. */
function jobsOf(summary: Summary): Job[] {
  const jobs: Job[] = [];
  const add = (key: string, job: { count: number; more: boolean } | undefined, href: () => AppHref, message = key) => {
    if (job) jobs.push({ key, href: href(), message, values: jobCount(job) });
  };
  const { deliveriesDue: due, transfersArriving: arriving, countsToReview: review, lowStock: low } = summary;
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

/** The line's last height on this device, so the page below holds still while the answer loads. */
function readHeight(key: string): number {
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? ONE_LINE : Math.min(Number(stored) || 0, 400);
  } catch {
    return ONE_LINE;
  }
}

/**
 * Today's Stock line at the working branch: the jobs waiting that this person's stock roles let them act on. Nothing
 * for people without a stock role, when nothing waits, or when the read fails.
 */
export function TodayStockLine({ today }: { today: string }) {
  const { branch, email } = useStockBranch();
  if (!branch) return null;
  return <StockJobs key={branch.id} branchId={branch.id} today={today} storageKey={`today-stock-line:${email}:${branch.id}`} />;
}

function StockJobs({ branchId, today, storageKey }: { branchId: Id<"branches">; today: string; storageKey: string }) {
  const result = useQueryStatus(api.commerce.stockToday.summary, { branchId, today });
  const jobs = result.data ? jobsOf(result.data) : [];
  const line = useRef<HTMLElement>(null);
  const answered = result.status === "success";
  useEffect(() => {
    if (!answered) return;
    try {
      window.localStorage.setItem(storageKey, String(line.current?.offsetHeight ?? 0));
    } catch {
      // Private mode or a full quota: the next load holds one line.
    }
  });
  if (result.status === "pending") {
    const height = readHeight(storageKey);
    return height ? <div aria-hidden="true" style={{ minHeight: height }} /> : null;
  }
  return jobs.length ? <JobList ref={line} jobs={jobs} /> : null;
}

function JobList({ ref, jobs }: { ref: React.Ref<HTMLElement>; jobs: Job[] }) {
  const t = useTranslations("Commerce.stock.today");
  return (
    <nav ref={ref} aria-label={t("label")}>
      <ul className="flex flex-wrap items-center gap-x-2">
        {jobs.map((job, index) => (
          <li key={job.key} className="flex min-w-0 items-center gap-x-2">
            <Link href={job.href} className="inline-flex min-h-11 min-w-0 items-center text-sm font-semibold underline underline-offset-4">
              {t(job.message, job.values)}
            </Link>
            {index < jobs.length - 1 ? <span aria-hidden="true" className="text-muted-foreground">·</span> : null}
          </li>
        ))}
      </ul>
    </nav>
  );
}
